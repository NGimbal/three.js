import { Vector3 } from 'three';

/**
 * Handles mesh cutting operations based on geodesic distance field results.
 *
 * Cuts the mesh along the boundary where occluder and occludee distance fronts meet,
 * creating separate regions that can be properly layered.
 */

const _tempVec = new Vector3();

/**
 * Cuts a half-edge mesh along specified edges.
 */
class MeshCutter {

	/**
	 * @param {HalfEdgeMesh} mesh
	 */
	constructor( mesh ) {

		/** @type {HalfEdgeMesh} */
		this.mesh = mesh;

		/** @type {Map<number, HEVertex>} Original vertex ID -> new split vertex */
		this.splitVertices = new Map();

		/** @type {Set<HalfEdge>} Edges that have been cut */
		this.cutEdges = new Set();

	}

	/**
	 * Cut the mesh along edges from the geodesic distance field.
	 * @param {GeodesicDistanceField} distanceField
	 * @returns {number} Number of cuts made
	 */
	cutAlongDistanceField( distanceField ) {

		const cutEdges = distanceField.cutEdges;
		if ( cutEdges.length === 0 ) return 0;

		let cutCount = 0;

		// Group cut edges by face
		const cutsByFace = distanceField.getCutEdgesByFace();

		// Process each face
		for ( const [ face, cuts ] of cutsByFace ) {

			if ( cuts.length === 0 ) continue;

			// Sort cuts by parameter t for consistent processing
			cuts.sort( ( a, b ) => a.edge.id - b.edge.id );

			if ( cuts.length === 1 ) {

				// Single cut: edge to vertex (or creates a slit)
				// This is unusual but handle gracefully
				this.handleSingleCut( face, cuts[ 0 ] );
				cutCount ++;

			} else if ( cuts.length === 2 ) {

				// Two cuts: standard case, split face in two
				this.splitFaceWithTwoCuts( face, cuts[ 0 ], cuts[ 1 ] );
				cutCount ++;

			} else if ( cuts.length === 3 ) {

				// Three cuts: triangle split into three parts
				// Rare but possible at corners
				this.handleTripleCut( face, cuts );
				cutCount ++;

			}

		}

		return cutCount;

	}

	/**
	 * Handle a single cut edge on a face (unusual case).
	 * @param {HEFace} face
	 * @param {Object} cut
	 */
	handleSingleCut( face, cut ) {

		// Insert vertex on the cut edge
		const newVertex = this.mesh.splitEdge( cut.edge, cut.t );

		if ( newVertex ) {

			// Mark the resulting edges as cut edges
			cut.edge.isCutEdge = true;
			if ( cut.edge.next ) cut.edge.next.isCutEdge = true;

			newVertex.worldPosition.copy( cut.position );

		}

	}

	/**
	 * Split a face with two cut points, creating two new faces.
	 * @param {HEFace} face
	 * @param {Object} cut1
	 * @param {Object} cut2
	 */
	splitFaceWithTwoCuts( face, cut1, cut2 ) {

		// Insert vertices at cut points
		const v1 = this.insertCutVertex( cut1 );
		const v2 = this.insertCutVertex( cut2 );

		if ( ! v1 || ! v2 || v1 === v2 ) return;

		// Split the face using the two new vertices
		const newEdge = this.mesh.splitFace( face, v1, v2 );

		if ( newEdge ) {

			// Mark as cut edge
			newEdge.isCutEdge = true;
			if ( newEdge.twin ) newEdge.twin.isCutEdge = true;

			this.cutEdges.add( newEdge );

		}

	}

	/**
	 * Handle three cut points on a face.
	 * @param {HEFace} face
	 * @param {Object[]} cuts
	 */
	handleTripleCut( face, cuts ) {

		// Insert all three vertices first
		const vertices = cuts.map( cut => this.insertCutVertex( cut ) ).filter( v => v );

		if ( vertices.length < 2 ) return;

		// Connect first two
		if ( vertices.length >= 2 ) {

			const newEdge = this.mesh.splitFace( face, vertices[ 0 ], vertices[ 1 ] );

			if ( newEdge ) {

				newEdge.isCutEdge = true;
				if ( newEdge.twin ) newEdge.twin.isCutEdge = true;

			}

		}

		// For third vertex, would need to split one of the resulting faces
		// This is complex and rare - skip for now

	}

	/**
	 * Insert a vertex at a cut location.
	 * @param {Object} cut - Cut info with edge, t, position
	 * @returns {HEVertex|null}
	 */
	insertCutVertex( cut ) {

		// Check if we've already split this edge
		const edgeKey = `${cut.edge.id}`;
		if ( this.splitVertices.has( edgeKey ) ) {

			return this.splitVertices.get( edgeKey );

		}

		// Check if cut is at an existing vertex (t near 0 or 1)
		if ( cut.t < 0.01 ) {

			return cut.vertex1;

		}

		if ( cut.t > 0.99 ) {

			return cut.vertex2;

		}

		// Split the edge to create new vertex
		const newVertex = this.mesh.splitEdge( cut.edge, cut.t );

		if ( newVertex ) {

			newVertex.worldPosition.copy( cut.position );
			this.splitVertices.set( edgeKey, newVertex );

			// Also record for twin edge if exists
			if ( cut.edge.twin ) {

				this.splitVertices.set( `${cut.edge.twin.id}`, newVertex );

			}

		}

		return newVertex;

	}

	/**
	 * After cutting, rebuild regions using flood fill.
	 * @returns {number} Number of new regions
	 */
	rebuildRegions() {

		return this.mesh.buildRegions();

	}

	/**
	 * Mark edges as cut edges based on source type changes.
	 * @param {GeodesicDistanceField} distanceField
	 */
	markCutEdges( distanceField ) {

		for ( const he of this.mesh.halfEdges ) {

			const v1 = he.origin;
			const v2 = he.vertex;

			if ( ! v1 || ! v2 ) continue;

			const source1 = distanceField.getSource( v1 );
			const source2 = distanceField.getSource( v2 );

			if ( source1 && source2 && source1 !== source2 ) {

				he.isCutEdge = true;

			}

		}

	}

	/**
	 * Extract the layer containing the specified regions (typically occluders).
	 * Sets layer IDs on faces and updates the mesh.
	 * @param {Set<number>} regionIds - Region IDs to extract to a new layer
	 * @param {number} layerId - Layer ID to assign
	 * @param {Map<number, Region>} regions
	 */
	extractLayer( regionIds, layerId, regions ) {

		// Find all faces in the specified regions
		for ( const regionId of regionIds ) {

			const region = regions.get( regionId );
			if ( ! region ) continue;

			for ( const face of region.faces ) {

				face.layerId = layerId;

			}

			region.layerId = layerId;

		}

	}

	/**
	 * Get connected components of faces based on region boundaries and cuts.
	 * @returns {Array<Set<HEFace>>}
	 */
	getConnectedComponents() {

		const components = [];
		const visited = new Set();

		for ( const face of this.mesh.faces ) {

			if ( visited.has( face ) || ! face.isFrontFacing ) continue;

			const component = new Set();
			const stack = [ face ];

			while ( stack.length > 0 ) {

				const current = stack.pop();
				if ( visited.has( current ) ) continue;

				visited.add( current );
				component.add( current );

				// Visit adjacent faces not separated by cuts
				for ( const he of current.halfEdges() ) {

					if ( he.isCutEdge || he.isContour ) continue;
					if ( ! he.twin || ! he.twin.face ) continue;

					const neighbor = he.twin.face;
					if ( ! visited.has( neighbor ) && neighbor.isFrontFacing ) {

						stack.push( neighbor );

					}

				}

			}

			if ( component.size > 0 ) {

				components.push( component );

			}

		}

		return components;

	}

	/**
	 * Assign layer IDs to all faces based on connected components and occlusion.
	 * @param {AdjacencyOcclusionGraph} graph
	 * @param {Map<number, Region>} regions
	 * @returns {number} Number of layers created
	 */
	assignLayers( graph, regions ) {

		// Get regions sorted by topological order (back to front)
		const sortedRegions = this.topologicalSortRegions( graph );

		let currentLayerId = 0;

		// Assign layer IDs
		for ( const regionId of sortedRegions ) {

			const region = regions.get( regionId );
			if ( ! region || region.layerId >= 0 ) continue;

			const node = graph.nodes.get( regionId );
			if ( ! node ) continue;

			// Layer ID = max(occluder layer IDs) + 1
			let maxOccluderLayer = - 1;

			for ( const occluderId of node.occludedBy ) {

				const occluderRegion = regions.get( occluderId );
				if ( occluderRegion && occluderRegion.layerId >= 0 ) {

					maxOccluderLayer = Math.max( maxOccluderLayer, occluderRegion.layerId );

				}

			}

			region.layerId = maxOccluderLayer + 1;

			// Assign to faces
			for ( const face of region.faces ) {

				face.layerId = region.layerId;

			}

			currentLayerId = Math.max( currentLayerId, region.layerId + 1 );

		}

		return currentLayerId;

	}

	/**
	 * Topologically sort regions based on occlusion arcs.
	 * @param {AdjacencyOcclusionGraph} graph
	 * @returns {number[]} Region IDs in sorted order
	 */
	topologicalSortRegions( graph ) {

		const result = [];
		const inDegree = new Map();
		const queue = [];

		// Calculate in-degrees (number of occluders)
		for ( const [ nodeId, node ] of graph.nodes ) {

			inDegree.set( nodeId, node.occludedBy.size );

			if ( node.occludedBy.size === 0 ) {

				queue.push( nodeId );

			}

		}

		// Process nodes with no incoming edges
		while ( queue.length > 0 ) {

			const nodeId = queue.shift();
			result.push( nodeId );

			const node = graph.nodes.get( nodeId );
			if ( ! node ) continue;

			// Reduce in-degree of occludees
			for ( const occludeeId of node.occludes ) {

				const newDegree = inDegree.get( occludeeId ) - 1;
				inDegree.set( occludeeId, newDegree );

				if ( newDegree === 0 ) {

					queue.push( occludeeId );

				}

			}

		}

		// Add any remaining nodes (in case of cycles)
		for ( const nodeId of graph.nodes.keys() ) {

			if ( ! result.includes( nodeId ) ) {

				result.push( nodeId );

			}

		}

		return result;

	}

	/**
	 * Merge adjacent regions with the same layer ID.
	 * @param {Map<number, Region>} regions
	 * @returns {Map<number, Set<number>>} Layer ID -> merged region IDs
	 */
	mergeRegionsByLayer( regions ) {

		const layerToRegions = new Map();

		for ( const [ regionId, region ] of regions ) {

			if ( region.layerId < 0 ) continue;

			if ( ! layerToRegions.has( region.layerId ) ) {

				layerToRegions.set( region.layerId, new Set() );

			}

			layerToRegions.get( region.layerId ).add( regionId );

		}

		return layerToRegions;

	}

	/**
	 * Get statistics about the cuts.
	 * @returns {Object}
	 */
	getStats() {

		return {
			splitVertices: this.splitVertices.size,
			cutEdges: this.cutEdges.size
		};

	}

}

export { MeshCutter };
