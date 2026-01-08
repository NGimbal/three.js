/**
 * Extracts boundary paths from mesh layers for SVG output.
 *
 * Boundaries are traced as ordered sequences of vertices/edges that
 * separate different layers or form the silhouette of a layer.
 */

/**
 * A boundary path (polyline in screen space).
 */
class BoundaryPath {

	constructor() {

		/** @type {Array<{x: number, y: number}>} Points in screen space */
		this.points = [];

		/** @type {boolean} Whether this boundary is closed */
		this.isClosed = false;

		/** @type {number} Layer ID on one side */
		this.layerId = - 1;

		/** @type {number} Adjacent layer ID (or -1 for external boundary) */
		this.adjacentLayerId = - 1;

		/** @type {boolean} Whether this is a contour (silhouette) */
		this.isContour = false;

	}

	/**
	 * Add a point to the path.
	 * @param {number} x
	 * @param {number} y
	 */
	addPoint( x, y ) {

		this.points.push( { x, y } );

	}

	/**
	 * Get the number of points.
	 * @returns {number}
	 */
	get length() {

		return this.points.length;

	}

	/**
	 * Close the path if start and end are close enough.
	 * @param {number} [tolerance=1e-6]
	 */
	tryClose( tolerance = 1e-6 ) {

		if ( this.points.length < 3 ) return;

		const first = this.points[ 0 ];
		const last = this.points[ this.points.length - 1 ];

		const dx = last.x - first.x;
		const dy = last.y - first.y;

		if ( dx * dx + dy * dy < tolerance * tolerance ) {

			this.points.pop(); // Remove duplicate end point
			this.isClosed = true;

		}

	}

	/**
	 * Reverse the point order.
	 */
	reverse() {

		this.points.reverse();

	}

	/**
	 * Simplify the path using Douglas-Peucker algorithm.
	 * @param {number} tolerance
	 */
	simplify( tolerance ) {

		if ( this.points.length < 3 ) return;

		this.points = douglasPeucker( this.points, tolerance );

	}

}

/**
 * Douglas-Peucker polyline simplification.
 * @param {Array<{x: number, y: number}>} points
 * @param {number} tolerance
 * @returns {Array<{x: number, y: number}>}
 */
function douglasPeucker( points, tolerance ) {

	if ( points.length < 3 ) return points;

	// Find the point with maximum distance from the line between first and last
	let maxDist = 0;
	let maxIndex = 0;

	const first = points[ 0 ];
	const last = points[ points.length - 1 ];

	for ( let i = 1; i < points.length - 1; i ++ ) {

		const dist = perpendicularDistance( points[ i ], first, last );

		if ( dist > maxDist ) {

			maxDist = dist;
			maxIndex = i;

		}

	}

	// If max distance exceeds tolerance, recursively simplify
	if ( maxDist > tolerance ) {

		const left = douglasPeucker( points.slice( 0, maxIndex + 1 ), tolerance );
		const right = douglasPeucker( points.slice( maxIndex ), tolerance );

		// Combine results (remove duplicate point at junction)
		return left.slice( 0, - 1 ).concat( right );

	}

	// All points within tolerance, return only endpoints
	return [ first, last ];

}

/**
 * Calculate perpendicular distance from point to line.
 * @param {{x: number, y: number}} point
 * @param {{x: number, y: number}} lineStart
 * @param {{x: number, y: number}} lineEnd
 * @returns {number}
 */
function perpendicularDistance( point, lineStart, lineEnd ) {

	const dx = lineEnd.x - lineStart.x;
	const dy = lineEnd.y - lineStart.y;

	const lengthSq = dx * dx + dy * dy;

	if ( lengthSq < 1e-10 ) {

		// Line is a point
		return Math.sqrt(
			( point.x - lineStart.x ) ** 2 + ( point.y - lineStart.y ) ** 2
		);

	}

	// Project point onto line and find distance
	const t = ( ( point.x - lineStart.x ) * dx + ( point.y - lineStart.y ) * dy ) / lengthSq;

	const projX = lineStart.x + t * dx;
	const projY = lineStart.y + t * dy;

	return Math.sqrt( ( point.x - projX ) ** 2 + ( point.y - projY ) ** 2 );

}

/**
 * Extracts boundaries from a mesh organized into layers.
 */
class BoundaryExtractor {

	/**
	 * @param {HalfEdgeMesh} mesh
	 */
	constructor( mesh ) {

		/** @type {HalfEdgeMesh} */
		this.mesh = mesh;

		/** @type {Map<number, BoundaryPath[]>} Layer ID -> boundaries */
		this.layerBoundaries = new Map();

		/** @type {BoundaryPath[]} Contour/silhouette paths */
		this.contourPaths = [];

	}

	/**
	 * Extract all boundaries for all layers.
	 * @returns {Map<number, BoundaryPath[]>}
	 */
	extractAll() {

		this.layerBoundaries.clear();
		this.contourPaths = [];

		// Get all unique layer IDs
		const layerIds = new Set();

		for ( const face of this.mesh.faces ) {

			if ( face.layerId >= 0 ) {

				layerIds.add( face.layerId );

			}

		}

		// Extract boundaries for each layer
		for ( const layerId of layerIds ) {

			const boundaries = this.extractLayerBoundaries( layerId );
			this.layerBoundaries.set( layerId, boundaries );

		}

		// Extract contour paths
		this.contourPaths = this.extractContours();

		return this.layerBoundaries;

	}

	/**
	 * Extract boundaries for a specific layer.
	 * @param {number} layerId
	 * @returns {BoundaryPath[]}
	 */
	extractLayerBoundaries( layerId ) {

		const boundaries = [];
		const processedEdges = new Set();

		// Find all faces in this layer
		for ( const face of this.mesh.faces ) {

			if ( face.layerId !== layerId ) continue;

			// Check each edge of the face
			for ( const he of face.halfEdges() ) {

				if ( processedEdges.has( he.id ) ) continue;

				// Check if this edge is on layer boundary
				const neighborFace = he.twin ? he.twin.face : null;
				const neighborLayerId = neighborFace ? neighborFace.layerId : - 1;

				if ( neighborLayerId !== layerId ) {

					// This is a boundary edge
					const path = this.traceBoundary( he, layerId, processedEdges );

					if ( path && path.length > 1 ) {

						path.layerId = layerId;
						path.adjacentLayerId = neighborLayerId;
						boundaries.push( path );

					}

				}

			}

		}

		return boundaries;

	}

	/**
	 * Trace a boundary starting from a given edge.
	 * @param {HalfEdge} startEdge
	 * @param {number} layerId
	 * @param {Set<number>} processedEdges
	 * @returns {BoundaryPath}
	 */
	traceBoundary( startEdge, layerId, processedEdges ) {

		const path = new BoundaryPath();

		// Add starting vertex
		const startOrigin = startEdge.origin;

		if ( startOrigin ) {

			path.addPoint(
				startOrigin.screenPosition.x,
				startOrigin.screenPosition.y
			);

		}

		let currentEdge = startEdge;
		let iterations = 0;
		const maxIterations = this.mesh.halfEdges.length;

		while ( iterations < maxIterations ) {

			iterations ++;

			processedEdges.add( currentEdge.id );

			// Add destination vertex
			if ( currentEdge.vertex ) {

				path.addPoint(
					currentEdge.vertex.screenPosition.x,
					currentEdge.vertex.screenPosition.y
				);

			}

			// Find next boundary edge
			const nextEdge = this.findNextBoundaryEdge( currentEdge, layerId, processedEdges );

			if ( ! nextEdge ) {

				// End of open boundary
				break;

			}

			if ( nextEdge === startEdge ) {

				// Closed loop
				path.isClosed = true;
				break;

			}

			currentEdge = nextEdge;

		}

		path.tryClose();

		return path;

	}

	/**
	 * Find the next boundary edge in a trace.
	 * @param {HalfEdge} currentEdge
	 * @param {number} layerId
	 * @param {Set<number>} processedEdges
	 * @returns {HalfEdge|null}
	 */
	findNextBoundaryEdge( currentEdge, layerId, processedEdges ) {

		const vertex = currentEdge.vertex;
		if ( ! vertex ) return null;

		// Walk around the vertex to find the next boundary edge
		// We want to find an edge that:
		// 1. Belongs to a face in this layer
		// 2. Has its twin in a different layer (or no twin)
		// 3. Hasn't been processed yet

		for ( const he of vertex.outgoingHalfEdges() ) {

			if ( processedEdges.has( he.id ) ) continue;
			if ( ! he.face || he.face.layerId !== layerId ) continue;

			const neighborFace = he.twin ? he.twin.face : null;
			const neighborLayerId = neighborFace ? neighborFace.layerId : - 1;

			if ( neighborLayerId !== layerId ) {

				return he;

			}

		}

		return null;

	}

	/**
	 * Extract contour/silhouette paths.
	 * @returns {BoundaryPath[]}
	 */
	extractContours() {

		const contours = [];
		const processedEdges = new Set();

		for ( const he of this.mesh.halfEdges ) {

			if ( processedEdges.has( he.id ) ) continue;
			if ( ! he.isContour ) continue;

			const path = this.traceContour( he, processedEdges );

			if ( path && path.length > 1 ) {

				path.isContour = true;
				contours.push( path );

			}

		}

		return contours;

	}

	/**
	 * Trace a contour path.
	 * @param {HalfEdge} startEdge
	 * @param {Set<number>} processedEdges
	 * @returns {BoundaryPath}
	 */
	traceContour( startEdge, processedEdges ) {

		const path = new BoundaryPath();

		// Add starting vertex
		const startOrigin = startEdge.origin;

		if ( startOrigin ) {

			path.addPoint(
				startOrigin.screenPosition.x,
				startOrigin.screenPosition.y
			);

		}

		let currentEdge = startEdge;
		let iterations = 0;
		const maxIterations = this.mesh.halfEdges.length;

		while ( iterations < maxIterations ) {

			iterations ++;

			processedEdges.add( currentEdge.id );

			if ( currentEdge.twin ) {

				processedEdges.add( currentEdge.twin.id );

			}

			// Add destination vertex
			if ( currentEdge.vertex ) {

				path.addPoint(
					currentEdge.vertex.screenPosition.x,
					currentEdge.vertex.screenPosition.y
				);

			}

			// Find next contour edge
			const nextEdge = this.findNextContourEdge( currentEdge, processedEdges );

			if ( ! nextEdge ) break;

			if ( nextEdge === startEdge ) {

				path.isClosed = true;
				break;

			}

			currentEdge = nextEdge;

		}

		path.tryClose();

		return path;

	}

	/**
	 * Find the next contour edge.
	 * @param {HalfEdge} currentEdge
	 * @param {Set<number>} processedEdges
	 * @returns {HalfEdge|null}
	 */
	findNextContourEdge( currentEdge, processedEdges ) {

		const vertex = currentEdge.vertex;
		if ( ! vertex ) return null;

		// Look for another contour edge from this vertex
		for ( const he of vertex.outgoingHalfEdges() ) {

			if ( processedEdges.has( he.id ) ) continue;

			if ( he.isContour ) {

				return he;

			}

		}

		return null;

	}

	/**
	 * Get boundaries organized by shared edge with adjacent layer.
	 * This helps create smooth splines along shared boundaries.
	 * @returns {Map<string, BoundaryPath>}
	 */
	getSharedBoundaries() {

		const shared = new Map();

		for ( const [ layerId, boundaries ] of this.layerBoundaries ) {

			for ( const boundary of boundaries ) {

				if ( boundary.adjacentLayerId >= 0 ) {

					// Create key for shared boundary (smaller ID first)
					const id1 = Math.min( layerId, boundary.adjacentLayerId );
					const id2 = Math.max( layerId, boundary.adjacentLayerId );
					const key = `${id1}_${id2}`;

					if ( ! shared.has( key ) ) {

						shared.set( key, boundary );

					}

				}

			}

		}

		return shared;

	}

	/**
	 * Get all boundaries as a flat array.
	 * @returns {BoundaryPath[]}
	 */
	getAllBoundaries() {

		const all = [];

		for ( const boundaries of this.layerBoundaries.values() ) {

			all.push( ...boundaries );

		}

		return all;

	}

	/**
	 * Simplify all boundaries using Douglas-Peucker.
	 * @param {number} tolerance
	 */
	simplifyAll( tolerance ) {

		for ( const boundaries of this.layerBoundaries.values() ) {

			for ( const boundary of boundaries ) {

				boundary.simplify( tolerance );

			}

		}

		for ( const contour of this.contourPaths ) {

			contour.simplify( tolerance );

		}

	}

	/**
	 * Get statistics about extracted boundaries.
	 * @returns {Object}
	 */
	getStats() {

		let totalPaths = 0;
		let totalPoints = 0;
		let closedPaths = 0;

		for ( const boundaries of this.layerBoundaries.values() ) {

			for ( const boundary of boundaries ) {

				totalPaths ++;
				totalPoints += boundary.length;

				if ( boundary.isClosed ) closedPaths ++;

			}

		}

		return {
			layers: this.layerBoundaries.size,
			totalPaths: totalPaths,
			contourPaths: this.contourPaths.length,
			closedPaths: closedPaths,
			totalPoints: totalPoints,
			avgPointsPerPath: totalPaths > 0 ? totalPoints / totalPaths : 0
		};

	}

}

export { BoundaryExtractor, BoundaryPath };
