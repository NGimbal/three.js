import { Vector3 } from 'three';
import { IndexedPriorityQueue } from './PriorityQueue.js';

/**
 * Computes geodesic distance fields on a mesh with optional curvature weighting.
 *
 * The distance field is used to find the optimal cut location between
 * occluder and occludee regions - the cut is placed where the two distance
 * fronts meet.
 *
 * Curvature weighting places cuts along high-curvature features rather than
 * across them, resulting in more natural-looking boundaries.
 */

const _tempVec = new Vector3();
const _edgeVec = new Vector3();

/**
 * Distance field entry for a vertex.
 */
class DistanceEntry {

	constructor( vertex ) {

		/** @type {HEVertex} */
		this.vertex = vertex;

		/** @type {number} Distance from source */
		this.distance = Infinity;

		/** @type {string} Source type: 'occluder' or 'occludee' */
		this.source = null;

		/** @type {number} Source region ID */
		this.sourceRegionId = - 1;

	}

	get id() {

		return this.vertex.id;

	}

	get priority() {

		return this.distance;

	}

}

/**
 * Computes geodesic distance fields on a half-edge mesh.
 */
class GeodesicDistanceField {

	/**
	 * @param {HalfEdgeMesh} mesh
	 * @param {Object} [options]
	 * @param {boolean} [options.useCurvatureWeighting=true] - Weight by curvature
	 * @param {number} [options.curvatureWeight=1.0] - Curvature influence factor
	 */
	constructor( mesh, options = {} ) {

		/** @type {HalfEdgeMesh} */
		this.mesh = mesh;

		/** @type {boolean} Whether to use curvature weighting */
		this.useCurvatureWeighting = options.useCurvatureWeighting !== false;

		/** @type {number} Curvature weight factor */
		this.curvatureWeight = options.curvatureWeight ?? 1.0;

		/** @type {Map<number, DistanceEntry>} Vertex ID -> Distance entry */
		this.entries = new Map();

		/** @type {Array<{edge: HalfEdge, t: number, position: Vector3}>} Cut edges */
		this.cutEdges = [];

		/** @type {Map<number, number>} Precomputed vertex curvatures */
		this.vertexCurvatures = new Map();

	}

	/**
	 * Compute the distance field from occluder and occludee regions.
	 * @param {Set<number>} occluderRegionIds
	 * @param {Set<number>} occludeeRegionIds
	 * @param {Map<number, Region>} regions
	 */
	computeDistanceField( occluderRegionIds, occludeeRegionIds, regions ) {

		this.entries.clear();
		this.cutEdges = [];

		// Precompute curvatures if needed
		if ( this.useCurvatureWeighting ) {

			this.computeVertexCurvatures();

		}

		// Initialize entries for all vertices
		for ( const vertex of this.mesh.vertices ) {

			this.entries.set( vertex.id, new DistanceEntry( vertex ) );

		}

		// Initialize priority queue
		const pq = new IndexedPriorityQueue( ( a, b ) => a.priority - b.priority );

		// Add occluder boundary vertices as sources
		for ( const regionId of occluderRegionIds ) {

			const region = regions.get( regionId );
			if ( ! region ) continue;

			for ( const vertex of region.boundaryVertices ) {

				const entry = this.entries.get( vertex.id );
				if ( entry && entry.distance > 0 ) {

					entry.distance = 0;
					entry.source = 'occluder';
					entry.sourceRegionId = regionId;
					pq.push( entry );

				}

			}

		}

		// Add occludee boundary vertices as sources
		for ( const regionId of occludeeRegionIds ) {

			const region = regions.get( regionId );
			if ( ! region ) continue;

			for ( const vertex of region.boundaryVertices ) {

				const entry = this.entries.get( vertex.id );
				if ( entry && entry.distance > 0 ) {

					entry.distance = 0;
					entry.source = 'occludee';
					entry.sourceRegionId = regionId;
					pq.push( entry );

				}

			}

		}

		// Dijkstra's algorithm with curvature weighting
		while ( ! pq.isEmpty() ) {

			const current = pq.pop();
			const vertex = current.vertex;

			// Process neighbors
			for ( const neighbor of vertex.neighbors() ) {

				const neighborEntry = this.entries.get( neighbor.id );
				if ( ! neighborEntry ) continue;

				// Compute weighted edge length
				const edgeWeight = this.computeEdgeWeight( vertex, neighbor );
				const newDist = current.distance + edgeWeight;

				if ( newDist < neighborEntry.distance ) {

					neighborEntry.distance = newDist;
					neighborEntry.source = current.source;
					neighborEntry.sourceRegionId = current.sourceRegionId;

					pq.push( neighborEntry );

				}

			}

		}

		// Find cut edges (where sources differ)
		this.findCutEdges();

	}

	/**
	 * Compute curvature at all vertices.
	 */
	computeVertexCurvatures() {

		this.vertexCurvatures.clear();

		for ( const vertex of this.mesh.vertices ) {

			const curvature = this.estimateMeanCurvature( vertex );
			this.vertexCurvatures.set( vertex.id, curvature );

		}

	}

	/**
	 * Estimate mean curvature at a vertex using the discrete Laplace-Beltrami operator.
	 * @param {HEVertex} vertex
	 * @returns {number}
	 */
	estimateMeanCurvature( vertex ) {

		// Cotangent weights Laplacian approximation
		let totalArea = 0;
		let laplacian = new Vector3( 0, 0, 0 );

		const neighbors = [ ...vertex.neighbors() ];

		if ( neighbors.length < 2 ) return 0;

		// For each edge, compute cotangent weights
		for ( let i = 0; i < neighbors.length; i ++ ) {

			const vj = neighbors[ i ];
			const vk = neighbors[ ( i + 1 ) % neighbors.length ];

			// Edge vector from vertex to neighbor
			const eij = _tempVec.subVectors( vj.position, vertex.position );

			// Compute cotangent weights (simplified - using uniform weights as fallback)
			const cotAlpha = this.computeCotangentWeight( vertex, vj, vk );
			const cotBeta = this.computeCotangentWeight( vertex, vj, neighbors[ ( i - 1 + neighbors.length ) % neighbors.length ] );

			const weight = ( cotAlpha + cotBeta ) * 0.5;

			laplacian.addScaledVector( eij, weight );

			// Accumulate area (Voronoi or barycentric)
			totalArea += this.computeVertexAreaContribution( vertex, vj, vk );

		}

		if ( totalArea > 1e-10 ) {

			laplacian.divideScalar( 2 * totalArea );

		}

		// Mean curvature is half the magnitude of the mean curvature vector
		return laplacian.length() * 0.5;

	}

	/**
	 * Compute cotangent weight for edge ij with opposite vertex k.
	 * @param {HEVertex} vi
	 * @param {HEVertex} vj
	 * @param {HEVertex} vk
	 * @returns {number}
	 */
	computeCotangentWeight( vi, vj, vk ) {

		if ( ! vk ) return 1.0; // Fallback to uniform weight

		const a = vi.position.distanceTo( vk.position );
		const b = vj.position.distanceTo( vk.position );
		const c = vi.position.distanceTo( vj.position );

		// Use law of cosines: cos(angle) = (a² + b² - c²) / (2ab)
		const cosAngle = ( a * a + b * b - c * c ) / ( 2 * a * b + 1e-10 );
		const sinAngle = Math.sqrt( Math.max( 0, 1 - cosAngle * cosAngle ) );

		// Cotangent = cos / sin
		return cosAngle / ( sinAngle + 1e-10 );

	}

	/**
	 * Compute barycentric area contribution for a vertex in a triangle.
	 * @param {HEVertex} vi
	 * @param {HEVertex} vj
	 * @param {HEVertex} vk
	 * @returns {number}
	 */
	computeVertexAreaContribution( vi, vj, vk ) {

		if ( ! vk ) return 0;

		// Triangle area * 1/3 (barycentric approximation)
		const edge1 = _tempVec.subVectors( vj.position, vi.position );
		const edge2 = _edgeVec.subVectors( vk.position, vi.position );
		const cross = new Vector3().crossVectors( edge1, edge2 );

		return cross.length() / 6; // 1/3 of half the cross product magnitude

	}

	/**
	 * Compute weighted edge length.
	 * Lower weights on high-curvature edges places cuts along features.
	 * @param {HEVertex} v1
	 * @param {HEVertex} v2
	 * @returns {number}
	 */
	computeEdgeWeight( v1, v2 ) {

		const edgeLength = v1.worldPosition.distanceTo( v2.worldPosition );

		if ( ! this.useCurvatureWeighting ) {

			return edgeLength;

		}

		// Get average curvature along edge
		const curv1 = this.vertexCurvatures.get( v1.id ) || 0;
		const curv2 = this.vertexCurvatures.get( v2.id ) || 0;
		const avgCurvature = ( curv1 + curv2 ) * 0.5;

		// Weight function: w(κ) = 1 / (1 + |κ|)
		// This attenuates distance along high-curvature regions,
		// causing the cut to follow features rather than cross them
		const weight = 1.0 / ( 1.0 + this.curvatureWeight * Math.abs( avgCurvature ) );

		return edgeLength * weight;

	}

	/**
	 * Find edges where the distance sources differ (cut location).
	 */
	findCutEdges() {

		this.cutEdges = [];

		// Check each edge
		for ( const he of this.mesh.halfEdges ) {

			// Only process each edge once (use lower vertex ID first)
			const v1 = he.origin;
			const v2 = he.vertex;

			if ( ! v1 || ! v2 || v1.id > v2.id ) continue;

			const entry1 = this.entries.get( v1.id );
			const entry2 = this.entries.get( v2.id );

			if ( ! entry1 || ! entry2 ) continue;

			// Check if sources differ
			if ( entry1.source && entry2.source && entry1.source !== entry2.source ) {

				// Compute intersection point using linear interpolation
				const d1 = entry1.distance;
				const d2 = entry2.distance;

				// Find t where distances are equal (weighted by source)
				// For occluder vs occludee, we want the midpoint of the wavefronts
				const t = d1 / ( d1 + d2 );

				// Compute cut position
				const position = new Vector3().lerpVectors( v1.worldPosition, v2.worldPosition, t );

				this.cutEdges.push( {
					edge: he,
					t: t,
					position: position,
					vertex1: v1,
					vertex2: v2
				} );

			}

		}

	}

	/**
	 * Get the distance from a vertex to the nearest source.
	 * @param {HEVertex} vertex
	 * @returns {number}
	 */
	getDistance( vertex ) {

		const entry = this.entries.get( vertex.id );
		return entry ? entry.distance : Infinity;

	}

	/**
	 * Get the source type for a vertex.
	 * @param {HEVertex} vertex
	 * @returns {string|null}
	 */
	getSource( vertex ) {

		const entry = this.entries.get( vertex.id );
		return entry ? entry.source : null;

	}

	/**
	 * Get cut edges grouped by the face they belong to.
	 * @returns {Map<HEFace, Array>}
	 */
	getCutEdgesByFace() {

		const byFace = new Map();

		for ( const cut of this.cutEdges ) {

			const face = cut.edge.face;
			if ( ! face ) continue;

			if ( ! byFace.has( face ) ) {

				byFace.set( face, [] );

			}

			byFace.get( face ).push( cut );

		}

		return byFace;

	}

	/**
	 * Get a smoothed cut path as an ordered list of points.
	 * @returns {Vector3[]}
	 */
	getCutPath() {

		if ( this.cutEdges.length === 0 ) return [];

		// Build adjacency between cut edges (sharing a face)
		const adjacency = new Map();

		for ( const cut of this.cutEdges ) {

			adjacency.set( cut, [] );

		}

		// Find adjacent cuts (on same face)
		const byFace = this.getCutEdgesByFace();

		for ( const cuts of byFace.values() ) {

			for ( let i = 0; i < cuts.length; i ++ ) {

				for ( let j = i + 1; j < cuts.length; j ++ ) {

					adjacency.get( cuts[ i ] ).push( cuts[ j ] );
					adjacency.get( cuts[ j ] ).push( cuts[ i ] );

				}

			}

		}

		// Trace paths through cut edges
		const visited = new Set();
		const paths = [];

		for ( const startCut of this.cutEdges ) {

			if ( visited.has( startCut ) ) continue;

			const path = [ startCut.position.clone() ];
			visited.add( startCut );

			// Trace forward
			let current = startCut;

			while ( true ) {

				const neighbors = adjacency.get( current ).filter( c => ! visited.has( c ) );
				if ( neighbors.length === 0 ) break;

				current = neighbors[ 0 ];
				visited.add( current );
				path.push( current.position.clone() );

			}

			if ( path.length > 1 ) {

				paths.push( path );

			}

		}

		// Return longest path (main cut)
		return paths.reduce( ( longest, p ) => p.length > longest.length ? p : longest, [] );

	}

	/**
	 * Visualize the distance field as vertex colors.
	 * @param {number} maxDistance - Maximum distance for normalization
	 * @returns {Float32Array} RGB color array (3 values per vertex)
	 */
	getDistanceFieldColors( maxDistance = null ) {

		const colors = new Float32Array( this.mesh.vertices.length * 3 );

		// Find max distance if not provided
		if ( maxDistance === null ) {

			maxDistance = 0;

			for ( const entry of this.entries.values() ) {

				if ( entry.distance < Infinity ) {

					maxDistance = Math.max( maxDistance, entry.distance );

				}

			}

		}

		for ( let i = 0; i < this.mesh.vertices.length; i ++ ) {

			const vertex = this.mesh.vertices[ i ];
			const entry = this.entries.get( vertex.id );

			let r, g, b;

			if ( ! entry || entry.distance === Infinity ) {

				r = g = b = 0.5; // Gray for unreached

			} else {

				const t = entry.distance / ( maxDistance + 1e-10 );

				if ( entry.source === 'occluder' ) {

					// Blue gradient for occluder distance
					r = 0;
					g = t * 0.5;
					b = 1 - t * 0.5;

				} else {

					// Red/yellow gradient for occludee distance
					r = 1;
					g = t;
					b = 0;

				}

			}

			colors[ i * 3 ] = r;
			colors[ i * 3 + 1 ] = g;
			colors[ i * 3 + 2 ] = b;

		}

		return colors;

	}

	/**
	 * Get statistics about the distance field.
	 * @returns {Object}
	 */
	getStats() {

		let occluderCount = 0;
		let occludeeCount = 0;
		let unreachedCount = 0;
		let maxDistance = 0;

		for ( const entry of this.entries.values() ) {

			if ( entry.distance === Infinity ) {

				unreachedCount ++;

			} else {

				maxDistance = Math.max( maxDistance, entry.distance );

				if ( entry.source === 'occluder' ) {

					occluderCount ++;

				} else {

					occludeeCount ++;

				}

			}

		}

		return {
			vertices: this.entries.size,
			occluderVertices: occluderCount,
			occludeeVertices: occludeeCount,
			unreachedVertices: unreachedCount,
			maxDistance: maxDistance,
			cutEdges: this.cutEdges.length
		};

	}

}

export { GeodesicDistanceField, DistanceEntry };
