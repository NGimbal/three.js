import { Vector3, Raycaster } from 'three';

/**
 * Adjacency-Occlusion Graph for visibility analysis.
 *
 * This graph has:
 * - Nodes: One per constant visibility region
 * - Undirected edges: Between adjacent regions (sharing mesh edges)
 * - Directed arcs: From occluder regions to occludee regions
 *
 * Oriented cycles in this graph indicate visibility conflicts that require cuts.
 */

/**
 * A node in the adjacency-occlusion graph.
 */
class AONode {

	/**
	 * @param {Region} region - The region this node represents
	 */
	constructor( region ) {

		/** @type {number} Region ID */
		this.id = region.id;

		/** @type {Region} The associated region */
		this.region = region;

		/** @type {Set<number>} Adjacent region IDs (undirected edges) */
		this.adjacent = new Set();

		/** @type {Set<number>} Regions this one occludes (outgoing arcs) */
		this.occludes = new Set();

		/** @type {Set<number>} Regions that occlude this one (incoming arcs) */
		this.occludedBy = new Set();

		/** @type {boolean} Whether this node has been processed for layering */
		this.processed = false;

		/** @type {number} Assigned layer ID (-1 = unassigned) */
		this.layerId = - 1;

	}

	/**
	 * Check if this node is an occluder (has outgoing occlusion arcs).
	 * @returns {boolean}
	 */
	get isOccluder() {

		return this.occludes.size > 0;

	}

	/**
	 * Check if this node is an occludee (has incoming occlusion arcs).
	 * @returns {boolean}
	 */
	get isOccludee() {

		return this.occludedBy.size > 0;

	}

	/**
	 * Get the number of regions this node occludes.
	 * @returns {number}
	 */
	get occlusionCount() {

		return this.occludes.size;

	}

	/**
	 * Check if this node is connected to another (via adjacency or occlusion).
	 * @param {number} otherId
	 * @returns {boolean}
	 */
	isConnectedTo( otherId ) {

		return this.adjacent.has( otherId ) ||
			this.occludes.has( otherId ) ||
			this.occludedBy.has( otherId );

	}

}

const _rayOrigin = new Vector3();
const _rayDirection = new Vector3();

/**
 * The Adjacency-Occlusion Graph.
 */
class AdjacencyOcclusionGraph {

	/**
	 * @param {Map<number, Region>} regions - The regions from ViewMapBuilder
	 * @param {Camera} camera - The camera for occlusion testing
	 * @param {HalfEdgeMesh} mesh - The mesh for raycasting
	 */
	constructor( regions, camera, mesh ) {

		/** @type {Map<number, AONode>} Node ID -> Node */
		this.nodes = new Map();

		/** @type {Camera} */
		this.camera = camera;

		/** @type {HalfEdgeMesh} */
		this.mesh = mesh;

		/** @type {Vector3} Camera position */
		this.cameraPosition = new Vector3();

		/** @type {Raycaster} For occlusion testing */
		this.raycaster = new Raycaster();

		/** @type {number} Number of rays per region for occlusion testing */
		this.raysPerRegion = 5;

		// Build the graph
		this.buildFromRegions( regions );

	}

	/**
	 * Build the graph from regions.
	 * @param {Map<number, Region>} regions
	 */
	buildFromRegions( regions ) {

		this.nodes.clear();
		this.cameraPosition.setFromMatrixPosition( this.camera.matrixWorld );

		// Create nodes
		for ( const [ id, region ] of regions ) {

			this.nodes.set( id, new AONode( region ) );

		}

		// Build adjacency edges from region adjacency data
		for ( const [ id, region ] of regions ) {

			const node = this.nodes.get( id );

			for ( const adjacentId of region.adjacentRegions.keys() ) {

				if ( this.nodes.has( adjacentId ) ) {

					node.adjacent.add( adjacentId );

				}

			}

		}

		// Compute occlusion arcs via raycasting
		this.computeOcclusionArcs( regions );

	}

	/**
	 * Compute occlusion arcs between regions using raycasting.
	 * @param {Map<number, Region>} regions
	 */
	computeOcclusionArcs( regions ) {

		// Build a simple structure for raycasting
		const faceToRegion = new Map();

		for ( const [ regionId, region ] of regions ) {

			for ( const face of region.faces ) {

				faceToRegion.set( face.id, regionId );

			}

		}

		// For each region, cast rays and track occlusions
		for ( const [ regionId, region ] of regions ) {

			const node = this.nodes.get( regionId );
			if ( ! node ) continue;

			// Cast rays through multiple points in the region
			const rayPoints = this.getRegionRayPoints( region );

			for ( const point of rayPoints ) {

				// Ray from camera through this point
				_rayDirection.subVectors( point, this.cameraPosition ).normalize();

				// Find all intersections along this ray
				const intersections = this.castRayThroughMesh( this.cameraPosition, _rayDirection, faceToRegion );

				// Create occlusion arcs between consecutive regions
				for ( let i = 0; i < intersections.length - 1; i ++ ) {

					const nearRegionId = intersections[ i ].regionId;
					const farRegionId = intersections[ i + 1 ].regionId;

					if ( nearRegionId !== farRegionId ) {

						this.addOcclusionArc( nearRegionId, farRegionId );

					}

				}

			}

		}

	}

	/**
	 * Get points within a region to cast rays through.
	 * @param {Region} region
	 * @returns {Vector3[]}
	 */
	getRegionRayPoints( region ) {

		const points = [];

		// Always include centroid
		points.push( region.centroid3D.clone() );

		// Add face centroids if we need more points
		if ( this.raysPerRegion > 1 ) {

			const faces = [ ...region.faces ];
			const step = Math.max( 1, Math.floor( faces.length / ( this.raysPerRegion - 1 ) ) );

			for ( let i = 0; i < faces.length && points.length < this.raysPerRegion; i += step ) {

				points.push( faces[ i ].centroid.clone() );

			}

		}

		return points;

	}

	/**
	 * Cast a ray through the mesh and get all intersections.
	 * @param {Vector3} origin
	 * @param {Vector3} direction
	 * @param {Map<number, number>} faceToRegion
	 * @returns {Array<{distance: number, regionId: number}>}
	 */
	castRayThroughMesh( origin, direction, faceToRegion ) {

		const intersections = [];

		// Simple ray-triangle intersection for all front-facing faces
		for ( const face of this.mesh.faces ) {

			if ( ! face.isFrontFacing ) continue;

			const vertices = face.getVertices();
			if ( vertices.length < 3 ) continue;

			const hit = this.rayTriangleIntersect(
				origin,
				direction,
				vertices[ 0 ].worldPosition,
				vertices[ 1 ].worldPosition,
				vertices[ 2 ].worldPosition
			);

			if ( hit !== null && hit > 0 ) {

				const regionId = faceToRegion.get( face.id );
				if ( regionId !== undefined ) {

					intersections.push( { distance: hit, regionId: regionId } );

				}

			}

		}

		// Sort by distance (near to far)
		intersections.sort( ( a, b ) => a.distance - b.distance );

		// Remove duplicates (same region at similar distances)
		const filtered = [];
		let lastRegion = - 1;

		for ( const hit of intersections ) {

			if ( hit.regionId !== lastRegion ) {

				filtered.push( hit );
				lastRegion = hit.regionId;

			}

		}

		return filtered;

	}

	/**
	 * Möller–Trumbore ray-triangle intersection.
	 * @param {Vector3} origin
	 * @param {Vector3} direction
	 * @param {Vector3} v0
	 * @param {Vector3} v1
	 * @param {Vector3} v2
	 * @returns {number|null} Distance to intersection, or null if no hit
	 */
	rayTriangleIntersect( origin, direction, v0, v1, v2 ) {

		const EPSILON = 1e-8;

		const edge1 = _edge1.subVectors( v1, v0 );
		const edge2 = _edge2.subVectors( v2, v0 );

		const h = _h.crossVectors( direction, edge2 );
		const a = edge1.dot( h );

		if ( a > - EPSILON && a < EPSILON ) return null; // Ray parallel to triangle

		const f = 1 / a;
		const s = _s.subVectors( origin, v0 );
		const u = f * s.dot( h );

		if ( u < 0 || u > 1 ) return null;

		const q = _q.crossVectors( s, edge1 );
		const v = f * direction.dot( q );

		if ( v < 0 || u + v > 1 ) return null;

		const t = f * edge2.dot( q );

		return t > EPSILON ? t : null;

	}

	/**
	 * Add an occlusion arc from occluder to occludee.
	 * @param {number} occluderId
	 * @param {number} occludeeId
	 */
	addOcclusionArc( occluderId, occludeeId ) {

		const occluder = this.nodes.get( occluderId );
		const occludee = this.nodes.get( occludeeId );

		if ( ! occluder || ! occludee ) return;

		occluder.occludes.add( occludeeId );
		occludee.occludedBy.add( occluderId );

	}

	/**
	 * Remove an occlusion arc.
	 * @param {number} occluderId
	 * @param {number} occludeeId
	 */
	removeOcclusionArc( occluderId, occludeeId ) {

		const occluder = this.nodes.get( occluderId );
		const occludee = this.nodes.get( occludeeId );

		if ( occluder ) occluder.occludes.delete( occludeeId );
		if ( occludee ) occludee.occludedBy.delete( occluderId );

	}

	/**
	 * Get all nodes that are occluders (have outgoing arcs).
	 * @returns {AONode[]}
	 */
	getOccluders() {

		return [ ...this.nodes.values() ].filter( n => n.isOccluder );

	}

	/**
	 * Get all nodes that are occludees (have incoming arcs).
	 * @returns {AONode[]}
	 */
	getOccludees() {

		return [ ...this.nodes.values() ].filter( n => n.isOccludee );

	}

	/**
	 * Find the node with the most occlusion arcs (most occludees).
	 * @param {Set<number>} [nodeSet] - Optional subset of nodes to consider
	 * @returns {AONode|null}
	 */
	findMaxOccluder( nodeSet = null ) {

		let maxNode = null;
		let maxCount = 0;

		const nodes = nodeSet
			? [ ...nodeSet ].map( id => this.nodes.get( id ) ).filter( n => n )
			: this.nodes.values();

		for ( const node of nodes ) {

			const count = nodeSet
				? [ ...node.occludes ].filter( id => nodeSet.has( id ) ).length
				: node.occludes.size;

			if ( count > maxCount ) {

				maxCount = count;
				maxNode = node;

			}

		}

		return maxNode;

	}

	/**
	 * Get all nodes in a connected component (following both edges and arcs).
	 * @param {number} startId
	 * @returns {Set<number>}
	 */
	getConnectedComponent( startId ) {

		const component = new Set();
		const stack = [ startId ];

		while ( stack.length > 0 ) {

			const current = stack.pop();
			if ( component.has( current ) ) continue;

			const node = this.nodes.get( current );
			if ( ! node ) continue;

			component.add( current );

			// Follow all connections
			for ( const adj of node.adjacent ) {

				if ( ! component.has( adj ) ) stack.push( adj );

			}

			for ( const occ of node.occludes ) {

				if ( ! component.has( occ ) ) stack.push( occ );

			}

			for ( const occ of node.occludedBy ) {

				if ( ! component.has( occ ) ) stack.push( occ );

			}

		}

		return component;

	}

	/**
	 * Remove a node from the graph.
	 * @param {number} nodeId
	 */
	removeNode( nodeId ) {

		const node = this.nodes.get( nodeId );
		if ( ! node ) return;

		// Remove from adjacent nodes
		for ( const adjId of node.adjacent ) {

			const adj = this.nodes.get( adjId );
			if ( adj ) adj.adjacent.delete( nodeId );

		}

		// Remove occlusion arcs
		for ( const occId of node.occludes ) {

			const occ = this.nodes.get( occId );
			if ( occ ) occ.occludedBy.delete( nodeId );

		}

		for ( const occId of node.occludedBy ) {

			const occ = this.nodes.get( occId );
			if ( occ ) occ.occludes.delete( nodeId );

		}

		this.nodes.delete( nodeId );

	}

	/**
	 * Split a node into multiple sub-nodes after a mesh cut.
	 * @param {number} originalId - The original node ID
	 * @param {Region[]} newRegions - The new regions created by the cut
	 * @returns {number[]} IDs of the new nodes
	 */
	splitNode( originalId, newRegions ) {

		const original = this.nodes.get( originalId );
		if ( ! original ) return [];

		const newIds = [];

		// Create new nodes for each new region
		for ( const region of newRegions ) {

			const newNode = new AONode( region );
			this.nodes.set( region.id, newNode );
			newIds.push( region.id );

			// Copy adjacency from original (will be refined below)
			for ( const adjId of original.adjacent ) {

				if ( adjId !== originalId && ! newRegions.some( r => r.id === adjId ) ) {

					// Check if this new region is actually adjacent
					if ( region.adjacentRegions.has( adjId ) ) {

						newNode.adjacent.add( adjId );

						// Update the adjacent node
						const adj = this.nodes.get( adjId );
						if ( adj ) {

							adj.adjacent.delete( originalId );
							adj.adjacent.add( region.id );

						}

					}

				}

			}

		}

		// Add adjacency between new sibling regions
		for ( let i = 0; i < newRegions.length; i ++ ) {

			for ( let j = i + 1; j < newRegions.length; j ++ ) {

				const r1 = newRegions[ i ];
				const r2 = newRegions[ j ];

				if ( r1.adjacentRegions.has( r2.id ) ) {

					const n1 = this.nodes.get( r1.id );
					const n2 = this.nodes.get( r2.id );

					if ( n1 && n2 ) {

						n1.adjacent.add( r2.id );
						n2.adjacent.add( r1.id );

					}

				}

			}

		}

		// Remove original node
		this.removeNode( originalId );

		return newIds;

	}

	/**
	 * Check if the graph has any oriented cycles.
	 * An oriented cycle contains at least one occlusion arc.
	 * @returns {boolean}
	 */
	hasOrientedCycles() {

		// Quick check: if no occlusion arcs, no oriented cycles
		let hasOcclusion = false;

		for ( const node of this.nodes.values() ) {

			if ( node.occludes.size > 0 ) {

				hasOcclusion = true;
				break;

			}

		}

		if ( ! hasOcclusion ) return false;

		// Check for cycles in the directed subgraph (occlusion arcs only)
		return this.hasDirectedCycle();

	}

	/**
	 * Check if there's a directed cycle in the occlusion arcs.
	 * Uses DFS with coloring.
	 * @returns {boolean}
	 */
	hasDirectedCycle() {

		const WHITE = 0; // Unvisited
		const GRAY = 1; // Visiting (in current path)
		const BLACK = 2; // Visited (finished)

		const color = new Map();

		for ( const id of this.nodes.keys() ) {

			color.set( id, WHITE );

		}

		const dfs = ( nodeId ) => {

			color.set( nodeId, GRAY );

			const node = this.nodes.get( nodeId );
			if ( node ) {

				for ( const occludeeId of node.occludes ) {

					const c = color.get( occludeeId );

					if ( c === GRAY ) {

						// Found a back edge -> cycle
						return true;

					}

					if ( c === WHITE && dfs( occludeeId ) ) {

						return true;

					}

				}

			}

			color.set( nodeId, BLACK );
			return false;

		};

		for ( const id of this.nodes.keys() ) {

			if ( color.get( id ) === WHITE ) {

				if ( dfs( id ) ) return true;

			}

		}

		return false;

	}

	/**
	 * Get statistics about the graph.
	 * @returns {Object}
	 */
	getStats() {

		let adjacencyEdges = 0;
		let occlusionArcs = 0;

		for ( const node of this.nodes.values() ) {

			adjacencyEdges += node.adjacent.size;
			occlusionArcs += node.occludes.size;

		}

		// Adjacency edges are counted twice (once from each side)
		adjacencyEdges = Math.floor( adjacencyEdges / 2 );

		return {
			nodes: this.nodes.size,
			adjacencyEdges: adjacencyEdges,
			occlusionArcs: occlusionArcs,
			occluders: this.getOccluders().length,
			occludees: this.getOccludees().length,
			hasOrientedCycles: this.hasOrientedCycles()
		};

	}

}

// Temporary vectors for ray-triangle intersection
const _edge1 = new Vector3();
const _edge2 = new Vector3();
const _h = new Vector3();
const _s = new Vector3();
const _q = new Vector3();

export { AdjacencyOcclusionGraph, AONode };
