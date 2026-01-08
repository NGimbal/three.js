# SVGRenderer Visibility Algorithm Enhancement Plan

## Executive Summary

This plan describes the implementation of a graph-based visibility algorithm for SVGRenderer based on the academic approach shown in the reference figure. The algorithm solves the **cyclic occlusion problem** that the current Painter's Algorithm cannot handle.

### The Problem

The current SVGRenderer uses the Painter's Algorithm (sort faces by z-depth, render back-to-front). This fails when faces have cyclic depth relationships:
- Face A is in front of Face B
- Face B is in front of Face C
- Face C is in front of Face A

This creates rendering artifacts where faces are incorrectly ordered.

### The Solution

Implement a graph-based visibility algorithm that:
1. Detects visibility regions and their occlusion relationships
2. Identifies cyclic dependencies
3. Splits faces at conflict boundaries to resolve cycles
4. Produces a correct rendering order via topological sort

---

## Algorithm Overview (From Reference Figure)

### Stage a) Preprocess
- Remove back-facing triangles (already implemented via `checkBackfaceCulling`)
- Identify silhouette edges (edges between front-facing and back-facing triangles)

### Stage b) Constant Visibility Regions
- Project silhouette edges and mesh boundaries to 2D
- These contours partition the screen into regions of constant visibility
- Each region sees the same set of faces in the same relative depth order

### Stage c) Graph Construction
- **Nodes**: Each visibility region becomes a graph node
- **Undirected edges**: Connect neighboring regions (shared boundaries)
- **Directed arcs**: Point from occluding regions to occluded regions
- Direction determined by depth comparison at shared boundaries

### Stage d) Cut Determination
- Detect oriented cycles in the graph (layering inconsistencies)
- For each cycle, compute a distance field from occluder/occludee sources
- Find optimal cut location where occlusion relationship changes

### Stage e) Resolved Cycle
- Split the region at the cut location (e.g., region 2 → 2a + 2b)
- This breaks the cycle in the graph
- Repeat until no cycles remain

### Stage f) Final Layering
- Perform topological sort on the acyclic graph
- Render faces in sorted order

---

## Current Implementation Analysis

### Existing Code Structure

```
SVGRenderer.js (818 lines)
├── SVGObject class - Wrapper for SVG elements as 3D objects
└── SVGRenderer class
    ├── Projection: Uses Projector.projectScene()
    ├── Sorting: painterSortStable() - simple z-depth sort
    ├── Rendering: renderFace3(), renderLine(), renderSprite()
    └── Path batching: addPath(), flushPath()

Projector.js (1174 lines)
├── Renderable classes (Object, Face, Vertex, Line, Sprite)
├── RenderList - Manages projection pipeline
├── Visibility: checkBackfaceCulling(), checkTriangleVisibility()
├── Clipping: clipTriangle() (Sutherland-Hodgman), clipLine()
└── Sorting: painterSort(), painterSortStable()
```

### Key Data Available
- `RenderableFace`: Contains v1, v2, v3 (screen positions), normalModel, z, material
- Screen coordinates already computed via projection
- Back-face culling already filters faces

### Current Limitations
1. No silhouette edge detection
2. No region identification
3. No cycle detection/resolution
4. Simple z-depth sort fails for cyclic occlusions

---

## Implementation Plan

### Phase 1: Core Data Structures

#### 1.1 Create VisibilityGraph.js

```javascript
// New file: examples/jsm/renderers/VisibilityGraph.js

class VisibilityRegion {
    constructor(id) {
        this.id = id;
        this.faces = [];           // RenderableFace[] - faces in this region
        this.edges = [];           // Edge2D[] - boundary edges
        this.neighbors = new Set(); // VisibilityRegion IDs
        this.occluders = new Set(); // Regions that occlude this one (directed)
        this.occludees = new Set(); // Regions this one occludes (directed)
        this.depth = 0;            // Average depth for initial ordering
    }
}

class Edge2D {
    constructor(p1, p2, faceA, faceB) {
        this.p1 = p1;              // Vector2 - start point
        this.p2 = p2;              // Vector2 - end point
        this.faceA = faceA;        // RenderableFace on one side
        this.faceB = faceB;        // RenderableFace on other side (null for silhouette)
        this.isSilhouette = false; // True if silhouette edge
    }
}

class VisibilityGraph {
    constructor() {
        this.regions = new Map();  // id -> VisibilityRegion
        this.edges = [];           // All Edge2D
    }
}
```

#### 1.2 Create OcclusionResolver.js

```javascript
// New file: examples/jsm/renderers/OcclusionResolver.js

class OcclusionResolver {
    constructor() {
        this.graph = new VisibilityGraph();
    }

    // Main entry point
    resolve(faces) { ... }

    // Stage b: Identify regions
    computeVisibilityRegions(faces) { ... }

    // Stage c: Build graph
    buildOcclusionGraph(regions) { ... }

    // Stage d: Find cycles
    detectCycles() { ... }

    // Stage e: Resolve cycles
    resolveCycle(cycle) { ... }

    // Stage f: Final ordering
    topologicalSort() { ... }
}
```

### Phase 2: Silhouette Edge Detection

#### 2.1 Identify Silhouette Edges

Silhouette edges occur where:
- An edge is shared by exactly one front-facing and one back-facing triangle
- Or an edge is on the mesh boundary (only one triangle)

```javascript
function findSilhouetteEdges(faces) {
    const edgeMap = new Map(); // "v1_v2" -> {faces: [], edge}

    for (const face of faces) {
        // Get the 3 edges of this triangle
        const edges = [
            [face.v1, face.v2],
            [face.v2, face.v3],
            [face.v3, face.v1]
        ];

        for (const [va, vb] of edges) {
            const key = makeEdgeKey(va, vb);
            if (!edgeMap.has(key)) {
                edgeMap.set(key, { faces: [], va, vb });
            }
            edgeMap.get(key).faces.push(face);
        }
    }

    // Edges with only 1 face, or with different facing = silhouette
    const silhouetteEdges = [];
    for (const [key, data] of edgeMap) {
        if (data.faces.length === 1) {
            // Boundary edge
            silhouetteEdges.push(new Edge2D(data.va, data.vb, data.faces[0], null));
        } else if (data.faces.length === 2) {
            // Check if one face is front-facing and one is back-facing
            // (In our case, back-facing are already culled, so check depth order)
            // Actually we need to detect where depth ordering changes
        }
    }

    return silhouetteEdges;
}
```

### Phase 3: Visibility Region Computation

#### 3.1 Project Edges to 2D

All faces are already projected to screen space. We need to:
1. Extract all edges from projected faces
2. Find edge intersections
3. Partition the screen into regions

#### 3.2 Sweep Line Algorithm for Region Detection

Use a sweep line algorithm to find all intersection points and regions:

```javascript
function computeRegions(faces, silhouetteEdges) {
    // 1. Collect all 2D edges from faces
    const edges2D = [];
    for (const face of faces) {
        edges2D.push(
            new Edge2D(face.v1.positionScreen, face.v2.positionScreen, face),
            new Edge2D(face.v2.positionScreen, face.v3.positionScreen, face),
            new Edge2D(face.v3.positionScreen, face.v1.positionScreen, face)
        );
    }

    // 2. Find all edge intersections (Bentley-Ottmann or brute force)
    const intersections = findEdgeIntersections(edges2D);

    // 3. Build planar subdivision
    const subdivision = buildPlanarSubdivision(edges2D, intersections);

    // 4. Extract regions via face traversal
    return extractRegions(subdivision);
}
```

### Phase 4: Graph Construction

#### 4.1 Build Adjacency Graph

```javascript
function buildOcclusionGraph(regions, faces) {
    const graph = new VisibilityGraph();

    // Add all regions as nodes
    for (const region of regions) {
        graph.regions.set(region.id, region);
    }

    // For each pair of neighboring regions, determine occlusion
    for (const region of regions) {
        for (const neighborId of region.neighbors) {
            const neighbor = graph.regions.get(neighborId);

            // Sample depth at shared boundary
            const occlusionDir = determineOcclusion(region, neighbor);

            if (occlusionDir > 0) {
                region.occludees.add(neighborId);
                neighbor.occluders.add(region.id);
            } else if (occlusionDir < 0) {
                region.occluders.add(neighborId);
                neighbor.occludees.add(region.id);
            }
        }
    }

    return graph;
}
```

#### 4.2 Determine Occlusion Direction

```javascript
function determineOcclusion(regionA, regionB) {
    // Find shared boundary points
    const sharedPoints = findSharedBoundary(regionA, regionB);

    // Sample depth of both regions at these points
    let depthA = 0, depthB = 0;
    for (const point of sharedPoints) {
        depthA += sampleRegionDepth(regionA, point);
        depthB += sampleRegionDepth(regionB, point);
    }

    // Return direction: positive if A occludes B, negative if B occludes A
    return depthB - depthA; // Higher z = further = occluded
}
```

### Phase 5: Cycle Detection and Resolution

#### 5.1 Detect Cycles (Tarjan's Algorithm)

```javascript
function detectCycles(graph) {
    const visited = new Set();
    const recursionStack = new Set();
    const cycles = [];

    function dfs(nodeId, path) {
        if (recursionStack.has(nodeId)) {
            // Found cycle - extract it
            const cycleStart = path.indexOf(nodeId);
            cycles.push(path.slice(cycleStart));
            return;
        }

        if (visited.has(nodeId)) return;

        visited.add(nodeId);
        recursionStack.add(nodeId);
        path.push(nodeId);

        const node = graph.regions.get(nodeId);
        for (const occludeeId of node.occludees) {
            dfs(occludeeId, [...path]);
        }

        recursionStack.delete(nodeId);
    }

    for (const nodeId of graph.regions.keys()) {
        dfs(nodeId, []);
    }

    return cycles;
}
```

#### 5.2 Resolve Cycle via Splitting

```javascript
function resolveCycle(graph, cycle) {
    // 1. Find the edge in the cycle with the smallest depth difference
    let minEdge = null;
    let minDiff = Infinity;

    for (let i = 0; i < cycle.length; i++) {
        const fromId = cycle[i];
        const toId = cycle[(i + 1) % cycle.length];

        const diff = computeDepthDifference(graph, fromId, toId);
        if (Math.abs(diff) < minDiff) {
            minDiff = Math.abs(diff);
            minEdge = { from: fromId, to: toId, index: i };
        }
    }

    // 2. Split the region at the conflict boundary
    const regionToSplit = graph.regions.get(minEdge.to);
    const [regionA, regionB] = splitRegion(regionToSplit, minEdge.from);

    // 3. Update graph with new regions
    graph.regions.delete(minEdge.to);
    graph.regions.set(regionA.id, regionA);
    graph.regions.set(regionB.id, regionB);

    // 4. Update edges and neighbors
    updateGraphAfterSplit(graph, regionToSplit, regionA, regionB);
}
```

### Phase 6: Topological Sort and Final Rendering

#### 6.1 Kahn's Algorithm for Topological Sort

```javascript
function topologicalSort(graph) {
    const inDegree = new Map();
    const queue = [];
    const result = [];

    // Calculate in-degrees
    for (const [id, region] of graph.regions) {
        inDegree.set(id, region.occluders.size);
        if (region.occluders.size === 0) {
            queue.push(id);
        }
    }

    // Process queue
    while (queue.length > 0) {
        const nodeId = queue.shift();
        result.push(nodeId);

        const node = graph.regions.get(nodeId);
        for (const occludeeId of node.occludees) {
            inDegree.set(occludeeId, inDegree.get(occludeeId) - 1);
            if (inDegree.get(occludeeId) === 0) {
                queue.push(occludeeId);
            }
        }
    }

    return result;
}
```

### Phase 7: Integration with SVGRenderer

#### 7.1 Modify SVGRenderer.render()

```javascript
// In SVGRenderer.js

render(scene, camera) {
    // ... existing projection code ...

    _renderData = _projector.projectScene(scene, camera, this.sortObjects, this.sortElements);
    _elements = _renderData.elements;

    // NEW: Use advanced visibility sorting if enabled
    if (this.useAdvancedVisibility && _elements.length > 0) {
        const faces = _elements.filter(e => e instanceof RenderableFace);

        if (faces.length > 0) {
            const resolver = new OcclusionResolver();
            const sortedFaces = resolver.resolve(faces);

            // Replace faces in elements with sorted order
            _elements = reorderElements(_elements, sortedFaces);
        }
    } else if (this.sortElements) {
        // Existing painter's algorithm
        arraySortStable(_renderListPool, 0, _renderListCount);
    }

    // ... rest of render code ...
}
```

#### 7.2 Add Configuration Option

```javascript
// In SVGRenderer constructor
this.useAdvancedVisibility = false; // Enable for complex scenes with cyclic occlusion
```

---

## File Structure

```
examples/jsm/renderers/
├── SVGRenderer.js          (modify)
├── Projector.js            (no changes needed)
├── visibility/             (new directory)
│   ├── VisibilityGraph.js  (new)
│   ├── OcclusionResolver.js (new)
│   ├── SilhouetteDetector.js (new)
│   ├── RegionComputer.js   (new)
│   └── CycleResolver.js    (new)
```

---

## Implementation Order

### Step 1: Basic Infrastructure
1. Create `VisibilityGraph.js` with data structures
2. Create `OcclusionResolver.js` skeleton
3. Add `useAdvancedVisibility` flag to SVGRenderer

### Step 2: Simplified Face-Based Approach
Rather than full region computation, start with a simplified approach:
1. Treat each face as a "region"
2. Build occlusion graph based on face overlaps
3. Detect cycles among overlapping faces
4. Split overlapping faces at intersection lines

### Step 3: Overlap Detection
1. Implement 2D triangle-triangle intersection
2. For overlapping pairs, determine which is in front at overlap center
3. Build directed graph edges

### Step 4: Cycle Detection and Resolution
1. Implement Tarjan's algorithm for cycle detection
2. Implement face splitting at intersection edges
3. Re-integrate split faces into the graph

### Step 5: Final Integration
1. Implement topological sort
2. Integrate with SVGRenderer
3. Create test cases and examples

---

## Example Demonstration

### Test Scene: Interlocking Tori

Create an example with two interlocking tori (like linked chain rings):

```javascript
// examples/svg_visibility_test.html

const geometry1 = new THREE.TorusGeometry(1, 0.3, 16, 32);
const geometry2 = new THREE.TorusGeometry(1, 0.3, 16, 32);

const torus1 = new THREE.Mesh(geometry1, material1);
const torus2 = new THREE.Mesh(geometry2, material2);

torus2.rotation.y = Math.PI / 2;
torus2.position.x = 0.7;

scene.add(torus1);
scene.add(torus2);

renderer.useAdvancedVisibility = true;
```

This scene has cyclic occlusion that the Painter's Algorithm cannot handle correctly.

---

## Complexity Analysis

- **Face count**: N
- **Edge intersection detection**: O(N² log N) with Bentley-Ottmann, O(N²) brute force
- **Graph construction**: O(N²) worst case (all faces overlap)
- **Cycle detection**: O(V + E) where V = regions, E = edges
- **Face splitting**: O(K) where K = number of cycles
- **Topological sort**: O(V + E)

**Overall**: O(N² log N) dominated by intersection detection

For typical SVG use cases (few hundred to few thousand faces), this is acceptable.

---

## Simplification Options

If full implementation is too complex, consider these simplifications:

### Option A: Per-Face BSP Tree
- Build a BSP tree from faces
- Recursively split faces that span the splitting plane
- Traverse BSP tree back-to-front from camera
- Complexity: O(N² log N) but well-known algorithm

### Option B: Newell's Algorithm
- Sort faces by z-extent
- For overlapping faces, check if one is definitely in front
- If not, split one face by the plane of the other
- Repeat until no conflicts

### Option C: Conservative Depth Sorting
- Use existing painter's algorithm
- Detect overlapping faces with conflicting depths
- Only apply splitting/resolution to those faces

---

## Testing Strategy

1. **Unit Tests**
   - Triangle-triangle intersection
   - Cycle detection
   - Face splitting
   - Topological sort

2. **Visual Tests**
   - Single torus (no cycles)
   - Two intersecting cubes
   - Interlocking tori (has cycles)
   - Complex mesh (Stanford Bunny)

3. **Performance Tests**
   - Measure time for various face counts
   - Compare with baseline painter's algorithm

---

## Approval Checklist

Before implementation, please confirm:

- [ ] Overall approach is acceptable
- [ ] File structure is appropriate for three.js
- [ ] Simplified face-based approach is preferred over full region computation
- [ ] Test scene (interlocking tori) is appropriate
- [ ] Performance requirements (target face count range)
- [ ] Whether to make this opt-in (`useAdvancedVisibility = false` by default)

---

## References

The algorithm is based on academic work on vector graphics rendering of 3D scenes, specifically the graph-based visibility approach for handling cyclic occlusions in non-photorealistic rendering.
