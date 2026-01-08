# Layered SVG Renderer Implementation Plan

## Overview

This plan describes the implementation of a visibility-based mesh layering algorithm for generating artist-friendly SVG output from three.js meshes. Unlike the current SVGRenderer which outputs a "triangle soup", this algorithm produces properly layered vector regions that can be easily edited in tools like Illustrator or Inkscape.

## Problem Statement

**Current State**: The existing `SVGRenderer` in three.js renders each triangle as its own SVG path element. While technically correct, this produces unusable output for artists who need to edit or work with the vector graphics.

**Goal**: Implement an algorithm that:
1. Decomposes meshes into larger, coherent regions
2. Handles self-occlusion and occlusion cycles
3. Produces properly layered SVG with smooth boundaries
4. Places cuts away from contours (silhouettes) for better editability
5. Works with manifold meshes without self-intersection

## Algorithm Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                          ALGORITHM PIPELINE                                   │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                               │
│  1. PREPROCESS           2. VIEW MAP              3. BUILD GRAPH             │
│  ┌───────────┐          ┌───────────┐           ┌───────────────┐           │
│  │ Remove    │ ──────▶  │ Project   │ ──────▶   │ Create nodes  │           │
│  │ back-faces│          │ contours  │           │ for regions,  │           │
│  └───────────┘          │ Build     │           │ edges for     │           │
│                         │ regions   │           │ adjacency &   │           │
│                         └───────────┘           │ occlusion     │           │
│                                                 └───────────────┘           │
│                                    │                    │                    │
│                                    ▼                    ▼                    │
│  6. OUTPUT SVG           5. CUT MESH            4. FIND CYCLES              │
│  ┌───────────┐          ┌───────────┐           ┌───────────────┐           │
│  │ Extract   │ ◀──────  │ Compute   │ ◀──────   │ Identify      │           │
│  │ boundaries│          │ geodesic  │           │ oriented      │           │
│  │ Convert   │          │ distance, │           │ cycles that   │           │
│  │ to splines│          │ cut along │           │ need cuts     │           │
│  └───────────┘          │ equidist  │           └───────────────┘           │
│                         └───────────┘                                        │
│                                                                               │
└─────────────────────────────────────────────────────────────────────────────┘
```

## Module Architecture

```
examples/jsm/exporters/
├── LayeredSVGExporter.js          # Main entry point, orchestrates pipeline
├── layeredsvg/
│   ├── HalfEdgeMesh.js            # Half-edge mesh data structure
│   ├── ViewMapBuilder.js          # Contour projection and region building
│   ├── AdjacencyOcclusionGraph.js # Graph data structure and operations
│   ├── CycleResolver.js           # Cycle detection and resolution
│   ├── GeodesicDistanceField.js   # Distance computation with curvature
│   ├── MeshCutter.js              # Mesh cutting operations
│   ├── BoundaryExtractor.js       # Boundary path extraction
│   └── SplineFitter.js            # 2D spline fitting for smooth paths
```

## Detailed Implementation Steps

---

### Phase 1: Core Data Structures

#### 1.1 Half-Edge Mesh Data Structure (`HalfEdgeMesh.js`)

The algorithm requires efficient mesh traversal and cutting operations. We need a half-edge data structure.

**Key Classes:**

```javascript
class HalfEdge {
    vertex;           // Vertex this half-edge points TO
    face;             // Face this half-edge belongs to
    next;             // Next half-edge in face loop
    prev;             // Previous half-edge in face loop
    twin;             // Opposite half-edge (null if boundary)
    regionId;         // ID of constant visibility region
}

class HEVertex {
    position;         // Vector3
    halfEdge;         // One outgoing half-edge
    worldPosition;    // Transformed position
    screenPosition;   // Projected 2D position
}

class HEFace {
    halfEdge;         // One half-edge of this face
    normal;           // Face normal (world space)
    regionId;         // Constant visibility region ID
    layerId;          // Final layer assignment
    isFrontFacing;    // Back-face culling result
}
```

**Key Methods:**
- `fromBufferGeometry(geometry, matrixWorld)` - Convert three.js geometry
- `getFacesAroundVertex(vertex)` - Iterate faces sharing vertex
- `getAdjacentFaces(face)` - Get neighboring faces
- `splitFaceAlongEdge(face, edge, point)` - For mesh cutting
- `isManifold()` - Validate mesh topology
- `isBoundaryEdge(halfEdge)` - Check if edge is on mesh boundary

**Memory Considerations:**
- Use typed arrays for vertex positions
- Pool half-edge objects to reduce GC pressure
- Support incremental building for large meshes

---

#### 1.2 Constant Visibility Region (`Region.js`)

```javascript
class Region {
    id;                    // Unique region identifier
    faces;                 // Set<HEFace> - faces in this region
    boundaryEdges;         // Set<HalfEdge> - boundary half-edges
    adjacentRegions;       // Map<regionId, Set<HalfEdge>> - adjacency info
    occluders;             // Set<regionId> - regions occluding this one
    occludees;             // Set<regionId> - regions this one occludes
    centroid3D;            // Vector3 - center in 3D
    centroid2D;            // Vector2 - center in screen space
    layerId;               // Final layer assignment
}
```

---

### Phase 2: View Map Construction

#### 2.1 Contour Detection (`ViewMapBuilder.js`)

Contours are edges where front-facing meets back-facing triangles.

**Algorithm:**
```
for each edge in mesh:
    if edge.face.isFrontFacing != edge.twin.face.isFrontFacing:
        mark as contour edge
    else if edge is boundary:
        mark as silhouette edge
```

**Implementation:**
```javascript
class ViewMapBuilder {
    constructor(halfEdgeMesh, camera) {
        this.mesh = halfEdgeMesh;
        this.camera = camera;
        this.viewDirection = new Vector3();
        this.contourEdges = new Set();
        this.regions = new Map();
    }

    // Step 1: Compute front/back facing for each face
    computeFaceVisibility() {
        const camPos = this.camera.position;
        for (const face of this.mesh.faces) {
            const toCamera = camPos.clone().sub(face.centroid);
            face.isFrontFacing = face.normal.dot(toCamera) > 0;
        }
    }

    // Step 2: Find contour edges
    findContourEdges() {
        for (const halfEdge of this.mesh.halfEdges) {
            if (halfEdge.twin === null) {
                // Boundary edge - always a contour for front-facing faces
                if (halfEdge.face.isFrontFacing) {
                    this.contourEdges.add(halfEdge);
                }
            } else if (halfEdge.face.isFrontFacing !== halfEdge.twin.face.isFrontFacing) {
                // Silhouette edge
                this.contourEdges.add(halfEdge);
            }
        }
    }

    // Step 3: Cut mesh along contour planes (BSP-inspired)
    cutMeshAlongContours() {
        // For each contour segment, compute plane through viewpoint
        // Cut intersecting faces
    }

    // Step 4: Build regions via flood fill
    buildRegions() {
        // Flood fill from each unassigned front-facing face
        // Stop at contour edges and cuts
    }
}
```

#### 2.2 Mesh Cutting Along Contour Planes

For each contour edge, we need to cut faces that cross the plane containing the contour edge and the viewpoint.

**Key Steps:**
1. Compute plane equation: `plane = contourEdge × (viewpoint - contourEdge.midpoint)`
2. Find faces intersecting this plane (not part of contour)
3. For each intersecting face:
   - Classify vertices relative to plane
   - Compute intersection points on edges
   - Split face into 2-3 new faces
   - Update half-edge connectivity
4. Maintain robustness with epsilon tolerance

**Robustness Considerations:**
- Use configurable epsilon (default 1e-6)
- Handle degenerate cases (vertex on plane)
- Maintain manifold property during cuts
- Avoid creating sliver triangles

---

### Phase 3: Adjacency-Occlusion Graph

#### 3.1 Graph Data Structure (`AdjacencyOcclusionGraph.js`)

```javascript
class AOGraph {
    nodes;              // Map<regionId, AONode>
    adjacencyEdges;     // Set<{a: regionId, b: regionId}>
    occlusionArcs;      // Set<{from: regionId, to: regionId}> // from occludes to

    constructor(regions) {
        this.buildFromRegions(regions);
    }

    buildFromRegions(regions) {
        // Create nodes
        for (const region of regions) {
            this.nodes.set(region.id, new AONode(region));
        }

        // Create adjacency edges (from mesh topology)
        for (const region of regions) {
            for (const adjacentId of region.adjacentRegions.keys()) {
                this.addAdjacencyEdge(region.id, adjacentId);
            }
        }

        // Create occlusion arcs (from ray casting)
        this.computeOcclusionArcs();
    }

    computeOcclusionArcs() {
        // For each region, cast ray through centroid
        // Track successive intersections
        // Add arc from closer region to farther region
    }
}

class AONode {
    regionId;
    region;
    adjacentNodes;      // Set<regionId> - undirected adjacency
    occludedBy;         // Set<regionId> - incoming occlusion arcs
    occludes;           // Set<regionId> - outgoing occlusion arcs

    get isOccluder() { return this.occludes.size > 0; }
    get isOccludee() { return this.occludedBy.size > 0; }
}
```

#### 3.2 Occlusion Arc Computation

**Algorithm:**
```javascript
computeOcclusionArcs() {
    const raycaster = new Raycaster();

    for (const [regionId, node] of this.nodes) {
        const centroid = node.region.centroid3D;
        const rayDir = centroid.clone().sub(this.camera.position).normalize();

        raycaster.set(this.camera.position, rayDir);
        const intersections = raycaster.intersectObject(this.mesh, false);

        // Process intersections in order (near to far)
        let prevRegionId = null;
        for (const hit of intersections) {
            const hitRegionId = this.mesh.faces[hit.faceIndex].regionId;
            if (hitRegionId !== prevRegionId && prevRegionId !== null) {
                // Add occlusion arc: prevRegion occludes hitRegion
                this.addOcclusionArc(prevRegionId, hitRegionId);
            }
            prevRegionId = hitRegionId;
        }
    }
}
```

---

### Phase 4: Cycle Detection and Resolution

#### 4.1 Finding Oriented Cycles (`CycleResolver.js`)

An oriented cycle contains at least one occlusion arc and indicates a visibility conflict.

**Key Insight:** We only need to find strongly connected components (SCCs) that contain occlusion arcs.

```javascript
class CycleResolver {
    constructor(graph) {
        this.graph = graph;
    }

    // Find strongly connected components using Tarjan's algorithm
    findSCCs() {
        const sccs = [];
        const index = new Map();
        const lowlink = new Map();
        const onStack = new Set();
        const stack = [];
        let currentIndex = 0;

        const strongConnect = (nodeId) => {
            index.set(nodeId, currentIndex);
            lowlink.set(nodeId, currentIndex);
            currentIndex++;
            stack.push(nodeId);
            onStack.add(nodeId);

            const node = this.graph.nodes.get(nodeId);

            // Consider both adjacency edges and occlusion arcs (following direction)
            const successors = new Set([
                ...node.adjacentNodes,
                ...node.occludes
            ]);

            for (const successorId of successors) {
                if (!index.has(successorId)) {
                    strongConnect(successorId);
                    lowlink.set(nodeId, Math.min(lowlink.get(nodeId), lowlink.get(successorId)));
                } else if (onStack.has(successorId)) {
                    lowlink.set(nodeId, Math.min(lowlink.get(nodeId), index.get(successorId)));
                }
            }

            // If node is root of SCC
            if (lowlink.get(nodeId) === index.get(nodeId)) {
                const scc = [];
                let w;
                do {
                    w = stack.pop();
                    onStack.delete(w);
                    scc.push(w);
                } while (w !== nodeId);

                if (scc.length > 1 || this.hasOcclusionArcInSCC(scc)) {
                    sccs.push(scc);
                }
            }
        };

        for (const nodeId of this.graph.nodes.keys()) {
            if (!index.has(nodeId)) {
                strongConnect(nodeId);
            }
        }

        return sccs;
    }

    // Check if SCC contains at least one occlusion arc
    hasOcclusionArcInSCC(scc) {
        const sccSet = new Set(scc);
        for (const nodeId of scc) {
            const node = this.graph.nodes.get(nodeId);
            for (const occludee of node.occludes) {
                if (sccSet.has(occludee)) return true;
            }
        }
        return false;
    }
}
```

#### 4.2 Selecting Regions to Cut

**Heuristic:** Select the region with the largest number of occlusion arcs (most occludees).

```javascript
selectRegionsToCut(scc) {
    // Find node with most outgoing occlusion arcs
    let maxOccluder = null;
    let maxCount = 0;

    const sccSet = new Set(scc);

    for (const nodeId of scc) {
        const node = this.graph.nodes.get(nodeId);
        const occludeeCount = [...node.occludes].filter(id => sccSet.has(id)).length;
        if (occludeeCount > maxCount) {
            maxCount = occludeeCount;
            maxOccluder = nodeId;
        }
    }

    // Collect all adjacent occluders not neighboring an occludee
    const occluderSet = new Set([maxOccluder]);
    const occludeeSet = new Set(this.graph.nodes.get(maxOccluder).occludes);

    for (const nodeId of scc) {
        const node = this.graph.nodes.get(nodeId);
        if (node.isOccluder) {
            // Check if adjacent to any occludee
            const adjacentToOccludee = [...node.adjacentNodes].some(adj => occludeeSet.has(adj));
            if (!adjacentToOccludee) {
                occluderSet.add(nodeId);
            }
        }
    }

    return { occluders: occluderSet, occludees: occludeeSet };
}
```

---

### Phase 5: Geodesic Distance and Mesh Cutting

#### 5.1 Geodesic Distance Field (`GeodesicDistanceField.js`)

Compute weighted distance from occluder/occludee region sets.

**Algorithm:** Dijkstra-based front propagation along mesh edges.

```javascript
class GeodesicDistanceField {
    constructor(mesh, curvatureWeighting = true) {
        this.mesh = mesh;
        this.useCurvatureWeighting = curvatureWeighting;

        // Distance and source tracking per vertex
        this.distanceToOccluder = new Map();  // vertex -> distance
        this.distanceToOccludee = new Map();
        this.sourceType = new Map();          // vertex -> 'occluder' | 'occludee'
    }

    computeDistanceField(occluderRegions, occludeeRegions) {
        // Initialize priority queue with boundary vertices of source regions
        const pq = new PriorityQueue((a, b) => a.distance - b.distance);

        // Initialize occluder sources
        for (const regionId of occluderRegions) {
            const region = this.mesh.regions.get(regionId);
            for (const vertex of region.boundaryVertices) {
                this.distanceToOccluder.set(vertex, 0);
                this.sourceType.set(vertex, 'occluder');
                pq.push({ vertex, distance: 0, source: 'occluder' });
            }
        }

        // Initialize occludee sources
        for (const regionId of occludeeRegions) {
            const region = this.mesh.regions.get(regionId);
            for (const vertex of region.boundaryVertices) {
                this.distanceToOccludee.set(vertex, 0);
                if (!this.sourceType.has(vertex)) {
                    this.sourceType.set(vertex, 'occludee');
                }
                pq.push({ vertex, distance: 0, source: 'occludee' });
            }
        }

        // Dijkstra propagation
        while (!pq.isEmpty()) {
            const { vertex, distance, source } = pq.pop();

            const distMap = source === 'occluder' ? this.distanceToOccluder : this.distanceToOccludee;
            if (distMap.get(vertex) < distance) continue;  // Already processed with shorter distance

            // Propagate to neighbors
            for (const neighbor of this.mesh.getVertexNeighbors(vertex)) {
                const edgeWeight = this.computeEdgeWeight(vertex, neighbor);
                const newDist = distance + edgeWeight;

                if (!distMap.has(neighbor) || newDist < distMap.get(neighbor)) {
                    distMap.set(neighbor, newDist);

                    // Track source type (occluder wins ties for equidistant cut placement)
                    if (source === 'occluder' &&
                        (!this.sourceType.has(neighbor) || this.sourceType.get(neighbor) === 'occludee')) {
                        this.sourceType.set(neighbor, 'occluder');
                    } else if (!this.sourceType.has(neighbor)) {
                        this.sourceType.set(neighbor, 'occludee');
                    }

                    pq.push({ vertex: neighbor, distance: newDist, source });
                }
            }
        }
    }

    // Curvature-aware edge weighting
    computeEdgeWeight(v1, v2) {
        const edgeLength = v1.position.distanceTo(v2.position);

        if (!this.useCurvatureWeighting) {
            return edgeLength;
        }

        // Compute normal curvature in edge direction
        const edgeDir = v2.position.clone().sub(v1.position).normalize();
        const curvature = this.estimateNormalCurvature(v1, edgeDir);

        // Weight that attenuates distance along high-curvature directions
        // This places cuts along features rather than across them
        const weight = 1 / (1 + Math.abs(curvature));

        return edgeLength * weight;
    }

    // Estimate normal curvature using discrete differential geometry
    estimateNormalCurvature(vertex, direction) {
        // Use vertex normal and neighbor positions to estimate curvature
        // Simplified: use angle defect or fitting quadric
        // ...
    }

    // Find cut edges where the two distance fields meet
    findCutEdges() {
        const cutEdges = [];

        for (const edge of this.mesh.edges) {
            const v1 = edge.vertex;
            const v2 = edge.twin.vertex;

            const source1 = this.sourceType.get(v1);
            const source2 = this.sourceType.get(v2);

            // Edge crosses cut if source types differ
            if (source1 !== source2) {
                // Compute exact intersection point via linear interpolation
                const d1_occ = this.distanceToOccluder.get(v1) || Infinity;
                const d1_oce = this.distanceToOccludee.get(v1) || Infinity;
                const d2_occ = this.distanceToOccluder.get(v2) || Infinity;
                const d2_oce = this.distanceToOccludee.get(v2) || Infinity;

                // Find t where |d_occluder - d_occludee| crosses zero
                const diff1 = d1_occ - d1_oce;
                const diff2 = d2_occ - d2_oce;
                const t = diff1 / (diff1 - diff2);

                const cutPoint = v1.position.clone().lerp(v2.position, t);
                cutEdges.push({ edge, t, cutPoint });
            }
        }

        return cutEdges;
    }
}
```

#### 5.2 Mesh Cutting (`MeshCutter.js`)

```javascript
class MeshCutter {
    constructor(mesh) {
        this.mesh = mesh;
    }

    cutAlongEdges(cutEdges) {
        // Sort cut edges by face to batch operations
        const cutsByFace = new Map();

        for (const cut of cutEdges) {
            const face = cut.edge.face;
            if (!cutsByFace.has(face)) {
                cutsByFace.set(face, []);
            }
            cutsByFace.get(face).push(cut);
        }

        // Cut each affected face
        for (const [face, cuts] of cutsByFace) {
            this.cutFace(face, cuts);
        }

        // Update region assignments
        this.updateRegions();
    }

    cutFace(face, cuts) {
        if (cuts.length === 1) {
            // Cut enters from one edge, exits through opposite vertex
            // Create two new faces
        } else if (cuts.length === 2) {
            // Cut passes through two edges
            // Create two new faces
            this.splitFaceWithTwoCuts(face, cuts[0], cuts[1]);
        }
        // Handle edge cases...
    }

    splitFaceWithTwoCuts(face, cut1, cut2) {
        // Insert new vertices at cut points
        const v1 = this.mesh.insertVertexOnEdge(cut1.edge, cut1.t);
        const v2 = this.mesh.insertVertexOnEdge(cut2.edge, cut2.t);

        // Create new edge between cut points
        // Split face into two new faces
        // Update half-edge connectivity
        // Assign new faces to appropriate regions
    }

    updateRegions() {
        // After cuts, some regions are split
        // Run flood fill to reassign region IDs
        // Update graph accordingly
    }
}
```

---

### Phase 6: Layer Assignment and SVG Output

#### 6.1 Layer Assignment

```javascript
class LayerAssigner {
    constructor(graph) {
        this.graph = graph;
    }

    assignLayers() {
        // After all cycles resolved, graph is DAG
        // Use topological sort based on occlusion arcs
        const sorted = this.topologicalSort();

        // Assign layer IDs
        for (const nodeId of sorted) {
            const node = this.graph.nodes.get(nodeId);

            // Layer = max(occluder layers) + 1
            let maxOccluderLayer = -1;
            for (const occluderId of node.occludedBy) {
                const occluder = this.graph.nodes.get(occluderId);
                maxOccluderLayer = Math.max(maxOccluderLayer, occluder.region.layerId);
            }

            node.region.layerId = maxOccluderLayer + 1;
        }

        // Merge layers where possible
        this.mergeLayers();
    }

    topologicalSort() {
        // Kahn's algorithm
        const inDegree = new Map();
        const queue = [];
        const result = [];

        for (const [nodeId, node] of this.graph.nodes) {
            const degree = node.occludedBy.size;
            inDegree.set(nodeId, degree);
            if (degree === 0) queue.push(nodeId);
        }

        while (queue.length > 0) {
            const nodeId = queue.shift();
            result.push(nodeId);

            const node = this.graph.nodes.get(nodeId);
            for (const occludeeId of node.occludes) {
                inDegree.set(occludeeId, inDegree.get(occludeeId) - 1);
                if (inDegree.get(occludeeId) === 0) {
                    queue.push(occludeeId);
                }
            }
        }

        return result;
    }

    mergeLayers() {
        // Regions on the same layer with no occlusion between them
        // can share a layer
    }
}
```

#### 6.2 Boundary Extraction (`BoundaryExtractor.js`)

```javascript
class BoundaryExtractor {
    constructor(mesh) {
        this.mesh = mesh;
    }

    extractLayerBoundaries(layerId) {
        const boundaries = [];
        const processedEdges = new Set();

        // Find all boundary edges for this layer
        for (const face of this.mesh.faces) {
            if (face.layerId !== layerId) continue;

            let edge = face.halfEdge;
            do {
                // Check if edge is on layer boundary
                const neighborFace = edge.twin?.face;
                if (!neighborFace || neighborFace.layerId !== layerId) {
                    if (!processedEdges.has(edge)) {
                        const boundary = this.traceBoundary(edge, layerId, processedEdges);
                        boundaries.push(boundary);
                    }
                }
                edge = edge.next;
            } while (edge !== face.halfEdge);
        }

        return boundaries;
    }

    traceBoundary(startEdge, layerId, processedEdges) {
        const boundary = [];
        let edge = startEdge;

        do {
            processedEdges.add(edge);
            boundary.push(edge.vertex.screenPosition.clone());

            // Find next boundary edge
            edge = this.findNextBoundaryEdge(edge, layerId);
        } while (edge && edge !== startEdge);

        return boundary;
    }

    findNextBoundaryEdge(currentEdge, layerId) {
        // Walk around vertex to find next boundary edge
        let edge = currentEdge.next;
        while (edge !== currentEdge) {
            const neighborFace = edge.twin?.face;
            if (!neighborFace || neighborFace.layerId !== layerId) {
                return edge;
            }
            edge = edge.twin.next;
        }
        return null;
    }
}
```

#### 6.3 Spline Fitting (`SplineFitter.js`)

Convert polylines to smooth Bezier splines for SVG output.

```javascript
class SplineFitter {
    constructor(tolerance = 1.0) {
        this.tolerance = tolerance;
    }

    fitSpline(polyline) {
        // Use iterative Newton-Raphson fitting
        // Algorithm: Philip J. Schneider's curve fitting

        if (polyline.length < 2) return null;
        if (polyline.length === 2) {
            return this.createLineSegment(polyline[0], polyline[1]);
        }

        // Compute tangents at endpoints
        const t1 = this.estimateTangent(polyline, 0, true);
        const t2 = this.estimateTangent(polyline, polyline.length - 1, false);

        return this.fitCubicBezier(polyline, t1, t2, this.tolerance);
    }

    fitCubicBezier(points, t1, t2, tolerance) {
        // Chord-length parameterization
        const params = this.computeParameters(points);

        // Fit cubic Bezier
        const bezier = this.generateBezier(points, params, t1, t2);

        // Check fit quality
        const { maxError, splitIndex } = this.computeMaxError(points, params, bezier);

        if (maxError < tolerance) {
            return [bezier];
        }

        // Split and recurse
        const left = points.slice(0, splitIndex + 1);
        const right = points.slice(splitIndex);

        const tMid = this.estimateTangent(points, splitIndex, null);

        return [
            ...this.fitCubicBezier(left, t1, tMid, tolerance),
            ...this.fitCubicBezier(right, tMid, t2, tolerance)
        ];
    }

    generateBezier(points, params, t1, t2) {
        // Least-squares fitting of cubic Bezier
        // Using Newton-Raphson iteration for refinement
        // ...
    }

    toSVGPath(beziers) {
        if (beziers.length === 0) return '';

        let path = `M ${beziers[0].p0.x},${beziers[0].p0.y}`;

        for (const b of beziers) {
            path += ` C ${b.p1.x},${b.p1.y} ${b.p2.x},${b.p2.y} ${b.p3.x},${b.p3.y}`;
        }

        return path;
    }
}
```

#### 6.4 SVG Output (`LayeredSVGExporter.js`)

```javascript
class LayeredSVGExporter {
    constructor() {
        this.options = {
            precision: 3,
            includeContours: true,
            contourStroke: '#000000',
            contourWidth: 1,
            fillOpacity: 1,
            useCompoundPaths: true,  // For proper winding with holes
            splineTolerance: 1.0
        };
    }

    export(scene, camera, options = {}) {
        Object.assign(this.options, options);

        // Build half-edge mesh from scene
        const heMesh = this.buildHalfEdgeMesh(scene);

        // Run view map construction
        const viewMap = new ViewMapBuilder(heMesh, camera);
        viewMap.build();

        // Build adjacency-occlusion graph
        const graph = new AdjacencyOcclusionGraph(viewMap.regions, camera);

        // Resolve cycles
        const resolver = new CycleResolver(graph);
        while (resolver.hasCycles()) {
            const { occluders, occludees } = resolver.selectRegionsToCut();

            // Compute geodesic distance field
            const distField = new GeodesicDistanceField(heMesh);
            distField.computeDistanceField(occluders, occludees);

            // Cut mesh
            const cutEdges = distField.findCutEdges();
            const cutter = new MeshCutter(heMesh);
            cutter.cutAlongEdges(cutEdges);

            // Update graph
            graph.updateAfterCut();
        }

        // Assign layers
        const assigner = new LayerAssigner(graph);
        assigner.assignLayers();

        // Extract boundaries and generate SVG
        return this.generateSVG(heMesh, camera);
    }

    generateSVG(mesh, camera) {
        const width = camera.right - camera.left;
        const height = camera.top - camera.bottom;

        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', `${camera.left} ${camera.bottom} ${width} ${height}`);
        svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

        // Group layers
        const layers = this.groupByLayer(mesh);
        const sortedLayerIds = [...layers.keys()].sort((a, b) => a - b);

        // Create SVG groups for each layer (back to front)
        for (const layerId of sortedLayerIds) {
            const layerGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
            layerGroup.setAttribute('id', `layer-${layerId}`);

            // Extract boundaries
            const extractor = new BoundaryExtractor(mesh);
            const boundaries = extractor.extractLayerBoundaries(layerId);

            // Fit splines and create paths
            const fitter = new SplineFitter(this.options.splineTolerance);

            if (this.options.useCompoundPaths) {
                // Single compound path with all boundaries
                const pathData = boundaries.map(b => {
                    const splines = fitter.fitSpline(b);
                    return fitter.toSVGPath(splines) + ' Z';
                }).join(' ');

                const path = this.createPath(pathData, layers.get(layerId).color);
                layerGroup.appendChild(path);
            } else {
                // Separate path for each boundary
                for (const boundary of boundaries) {
                    const splines = fitter.fitSpline(boundary);
                    const pathData = fitter.toSVGPath(splines) + ' Z';
                    const path = this.createPath(pathData, layers.get(layerId).color);
                    layerGroup.appendChild(path);
                }
            }

            svg.appendChild(layerGroup);
        }

        // Add contours on top
        if (this.options.includeContours) {
            const contourGroup = this.createContourGroup(mesh);
            svg.appendChild(contourGroup);
        }

        return svg;
    }

    createPath(d, color) {
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', d);
        path.setAttribute('fill', color.getStyle());
        path.setAttribute('fill-opacity', this.options.fillOpacity);
        path.setAttribute('fill-rule', 'evenodd');
        return path;
    }

    createContourGroup(mesh) {
        const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        group.setAttribute('id', 'contours');
        group.setAttribute('fill', 'none');
        group.setAttribute('stroke', this.options.contourStroke);
        group.setAttribute('stroke-width', this.options.contourWidth);

        // Extract and fit contour splines
        const contours = this.extractContours(mesh);
        const fitter = new SplineFitter(this.options.splineTolerance);

        for (const contour of contours) {
            const splines = fitter.fitSpline(contour);
            const pathData = fitter.toSVGPath(splines);

            const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            path.setAttribute('d', pathData);
            group.appendChild(path);
        }

        return group;
    }
}
```

---

### Phase 7: Memory Optimization for Large Meshes

#### 7.1 Chunked Processing

For meshes with many faces, process in chunks to avoid memory exhaustion:

```javascript
class ChunkedProcessor {
    constructor(chunkSize = 10000) {
        this.chunkSize = chunkSize;
    }

    async processLargeMesh(geometry, callback) {
        const faceCount = geometry.index
            ? geometry.index.count / 3
            : geometry.attributes.position.count / 9;

        for (let i = 0; i < faceCount; i += this.chunkSize) {
            const end = Math.min(i + this.chunkSize, faceCount);

            // Process chunk
            await callback(i, end);

            // Yield to event loop
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }
}
```

#### 7.2 Spatial Acceleration

Use octree for efficient ray casting:

```javascript
class MeshOctree {
    constructor(mesh, maxDepth = 8, maxFacesPerNode = 32) {
        this.root = this.build(mesh.faces, mesh.boundingBox, 0, maxDepth, maxFacesPerNode);
    }

    raycast(ray) {
        // Efficient ray-mesh intersection using octree
    }
}
```

---

## Example Usage

```javascript
import { LayeredSVGExporter } from 'three/addons/exporters/LayeredSVGExporter.js';

// Create exporter
const exporter = new LayeredSVGExporter();

// Export scene
const svg = exporter.export(scene, camera, {
    precision: 3,
    includeContours: true,
    contourStroke: '#000000',
    contourWidth: 2,
    splineTolerance: 0.5
});

// Download or display
document.body.appendChild(svg);

// Or get as string
const serializer = new XMLSerializer();
const svgString = serializer.serializeToString(svg);
```

---

## Testing Strategy

### Unit Tests

1. **HalfEdgeMesh**
   - Test conversion from various BufferGeometry configurations
   - Test manifold validation
   - Test face splitting operations

2. **ViewMapBuilder**
   - Test contour detection on simple shapes (cube, torus)
   - Test region building correctness

3. **AdjacencyOcclusionGraph**
   - Test graph construction
   - Test occlusion arc computation

4. **CycleResolver**
   - Test SCC detection
   - Test cycle resolution on known cases

5. **GeodesicDistanceField**
   - Test distance computation accuracy
   - Test cut edge detection

### Integration Tests

1. **Simple Cases**
   - Cube (no self-occlusion)
   - Torus (simple self-occlusion)
   - Interlocking rings (occlusion cycle)

2. **Complex Cases**
   - Stanford Bunny
   - Dragon model
   - Multiple objects

### Visual Regression Tests

- Compare output SVGs against reference images
- Test various camera angles

---

## File Structure Summary

```
examples/jsm/exporters/
├── LayeredSVGExporter.js
└── layeredsvg/
    ├── HalfEdgeMesh.js
    ├── ViewMapBuilder.js
    ├── AdjacencyOcclusionGraph.js
    ├── CycleResolver.js
    ├── GeodesicDistanceField.js
    ├── MeshCutter.js
    ├── BoundaryExtractor.js
    ├── SplineFitter.js
    ├── PriorityQueue.js
    └── MeshOctree.js

examples/
├── webgl_exporter_layered_svg.html    # Demo/example page
└── screenshots/
    └── webgl_exporter_layered_svg.jpg

test/unit/src/exporters/
└── LayeredSVGExporter.tests.js
```

---

## Implementation Order

1. **Week 1-2: Core Data Structures**
   - [ ] HalfEdgeMesh.js - Half-edge mesh with all operations
   - [ ] PriorityQueue.js - For Dijkstra algorithm

2. **Week 3-4: View Map Construction**
   - [ ] ViewMapBuilder.js - Contour detection and region building
   - [ ] Initial testing with simple shapes

3. **Week 5-6: Graph and Cycle Detection**
   - [ ] AdjacencyOcclusionGraph.js
   - [ ] CycleResolver.js - Tarjan's SCC algorithm

4. **Week 7-8: Distance and Cutting**
   - [ ] GeodesicDistanceField.js - Curvature-weighted distances
   - [ ] MeshCutter.js - Mesh cutting operations

5. **Week 9-10: Output Generation**
   - [ ] BoundaryExtractor.js
   - [ ] SplineFitter.js - Bezier curve fitting
   - [ ] LayeredSVGExporter.js - Main entry point

6. **Week 11-12: Optimization and Polish**
   - [ ] MeshOctree.js - Spatial acceleration
   - [ ] Memory optimization
   - [ ] Example page and documentation

---

## Known Limitations

1. **Input Requirements**
   - Mesh must be manifold (no non-manifold edges)
   - No self-intersecting geometry
   - Works best with closed meshes

2. **Performance**
   - Not real-time (export operation)
   - Large meshes (>100k faces) may require chunked processing
   - Ray casting for occlusion detection is O(n²) worst case

3. **Output Quality**
   - Spline fitting may not perfectly capture sharp corners
   - Very thin regions may produce numerical instability

---

## References

1. Original Paper: "Layered Decomposition of 3D Meshes for Vector Graphics" (assumed based on algorithm description)
2. Appel, A. (1967). "The notion of quantitative invisibility"
3. Newell, M. E., Newell, R. G., & Sancha, T. L. (1972). "A solution to the hidden surface problem"
4. Grabli, S., et al. (2004). "Programmable style for NPR line drawing"
5. Schneider, P. J. (1990). "An Algorithm for Automatically Fitting Digitized Curves"
