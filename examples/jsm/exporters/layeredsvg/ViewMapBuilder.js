import { Vector3, Plane, Ray, Matrix4 } from 'three';

/**
 * Builds the view map by detecting contours and creating constant visibility regions.
 *
 * The view map decomposes the mesh into regions where visibility is constant -
 * each region has the same set of surfaces in front and behind it.
 */

const _plane = new Plane();
const _ray = new Ray();
const _v1 = new Vector3();
const _v2 = new Vector3();
const _v3 = new Vector3();
const _edgeVec = new Vector3();
const _toCamera = new Vector3();
const _planeNormal = new Vector3();
const _intersection = new Vector3();

/**
 * Represents a constant visibility region on the mesh.
 */
class Region {

	constructor( id ) {

		/** @type {number} Unique region identifier */
		this.id = id;

		/** @type {Set<HEFace>} Faces belonging to this region */
		this.faces = new Set();

		/** @type {Set<HalfEdge>} Boundary half-edges of this region */
		this.boundaryEdges = new Set();

		/** @type {Set<HEVertex>} Boundary vertices of this region */
		this.boundaryVertices = new Set();

		/** @type {Map<number, Set<HalfEdge>>} Adjacent region ID -> shared edges */
		this.adjacentRegions = new Map();

		/** @type {Vector3} Centroid in 3D world space */
		this.centroid3D = new Vector3();

		/** @type {Vector2} Centroid in 2D screen space */
		this.centroid2D = { x: 0, y: 0 };

		/** @type {number} Layer ID for final output (-1 = unassigned) */
		this.layerId = - 1;

		/** @type {*} Primary material for this region */
		this.material = null;

		/** @type {number} Average depth for sorting */
		this.averageDepth = 0;

	}

	/**
	 * Compute the centroid from all faces.
	 */
	computeCentroid() {

		this.centroid3D.set( 0, 0, 0 );

		if ( this.faces.size === 0 ) return;

		for ( const face of this.faces ) {

			this.centroid3D.add( face.centroid );

		}

		this.centroid3D.divideScalar( this.faces.size );

	}

	/**
	 * Compute average screen depth from face vertices.
	 */
	computeAverageDepth() {

		let totalDepth = 0;
		let count = 0;

		for ( const face of this.faces ) {

			for ( const vertex of face.vertices() ) {

				totalDepth += vertex.screenPosition.z;
				count ++;

			}

		}

		this.averageDepth = count > 0 ? totalDepth / count : 0;

	}

	/**
	 * Compute 2D centroid from projected vertices.
	 */
	computeCentroid2D() {

		let x = 0, y = 0;
		let count = 0;

		for ( const face of this.faces ) {

			for ( const vertex of face.vertices() ) {

				x += vertex.screenPosition.x;
				y += vertex.screenPosition.y;
				count ++;

			}

		}

		if ( count > 0 ) {

			this.centroid2D.x = x / count;
			this.centroid2D.y = y / count;

		}

	}

	/**
	 * Find boundary edges and adjacent regions.
	 */
	computeBoundary() {

		this.boundaryEdges.clear();
		this.boundaryVertices.clear();
		this.adjacentRegions.clear();

		for ( const face of this.faces ) {

			for ( const he of face.halfEdges() ) {

				// Check if this edge is on region boundary
				const neighborFace = he.twin ? he.twin.face : null;
				const neighborRegion = neighborFace ? neighborFace.regionId : - 1;

				if ( neighborRegion !== this.id ) {

					// This is a boundary edge
					this.boundaryEdges.add( he );

					// Add boundary vertices
					if ( he.vertex ) this.boundaryVertices.add( he.vertex );
					if ( he.origin ) this.boundaryVertices.add( he.origin );

					// Track adjacent region
					if ( neighborRegion >= 0 ) {

						if ( ! this.adjacentRegions.has( neighborRegion ) ) {

							this.adjacentRegions.set( neighborRegion, new Set() );

						}

						this.adjacentRegions.get( neighborRegion ).add( he );

					}

				}

			}

		}

	}

	/**
	 * Get the dominant material for this region.
	 */
	computeMaterial() {

		const materialCounts = new Map();

		for ( const face of this.faces ) {

			if ( face.material ) {

				const count = materialCounts.get( face.material ) || 0;
				materialCounts.set( face.material, count + 1 );

			}

		}

		let maxCount = 0;
		for ( const [ mat, count ] of materialCounts ) {

			if ( count > maxCount ) {

				maxCount = count;
				this.material = mat;

			}

		}

	}

}

/**
 * Builds view map from a half-edge mesh.
 */
class ViewMapBuilder {

	/**
	 * @param {HalfEdgeMesh} mesh - The half-edge mesh
	 * @param {Camera} camera - The camera for projection
	 */
	constructor( mesh, camera ) {

		/** @type {HalfEdgeMesh} */
		this.mesh = mesh;

		/** @type {Camera} */
		this.camera = camera;

		/** @type {Vector3} Camera position in world space */
		this.cameraPosition = new Vector3();

		/** @type {Matrix4} View-projection matrix */
		this.viewProjectionMatrix = new Matrix4();

		/** @type {Set<HalfEdge>} Contour/silhouette edges */
		this.contourEdges = new Set();

		/** @type {Map<number, Region>} Region ID -> Region */
		this.regions = new Map();

		/** @type {number} Epsilon for plane intersection tests */
		this.epsilon = 1e-6;

		/** @type {boolean} Whether to cut mesh along contour planes */
		this.enableContourCuts = true;

	}

	/**
	 * Build the complete view map.
	 * @returns {Map<number, Region>} The regions
	 */
	build() {

		// Get camera info
		this.cameraPosition.setFromMatrixPosition( this.camera.matrixWorld );
		this.viewProjectionMatrix.multiplyMatrices(
			this.camera.projectionMatrix,
			this.camera.matrixWorldInverse
		);

		// Step 1: Compute face visibility (front/back facing)
		this.computeFaceVisibility();

		// Step 2: Project vertices to screen space
		this.mesh.projectVertices( this.viewProjectionMatrix );

		// Step 3: Find contour edges
		this.findContourEdges();

		// Step 4: Cut mesh along contour planes (optional, for precise regions)
		if ( this.enableContourCuts ) {

			this.cutAlongContourPlanes();

		}

		// Step 5: Build regions via flood fill
		this.buildRegions();

		// Step 6: Compute region properties
		this.computeRegionProperties();

		return this.regions;

	}

	/**
	 * Compute front/back facing for all faces.
	 */
	computeFaceVisibility() {

		this.mesh.computeFaceVisibility( this.cameraPosition );

	}

	/**
	 * Find all contour/silhouette edges.
	 */
	findContourEdges() {

		this.contourEdges.clear();

		for ( const he of this.mesh.halfEdges ) {

			if ( ! he.face || ! he.face.isFrontFacing ) continue;

			// Boundary edge on front-facing face is a contour
			if ( he.isBoundary ) {

				he.isContour = true;
				this.contourEdges.add( he );
				continue;

			}

			// Edge between front and back facing faces is a silhouette
			if ( he.twin && he.twin.face && ! he.twin.face.isFrontFacing ) {

				he.isContour = true;
				this.contourEdges.add( he );

			}

		}

	}

	/**
	 * Cut the mesh along planes defined by contour edges and camera.
	 * This creates the precise constant visibility regions.
	 */
	cutAlongContourPlanes() {

		// Collect all contour edges to process
		const contourEdges = [ ...this.contourEdges ];

		for ( const contourEdge of contourEdges ) {

			// Skip if edge was modified during previous cuts
			if ( ! contourEdge.face ) continue;

			// Compute the plane containing the contour edge and camera
			const plane = this.computeContourPlane( contourEdge );
			if ( ! plane ) continue;

			// Find and cut faces that intersect this plane
			this.cutFacesAlongPlane( plane, contourEdge );

		}

	}

	/**
	 * Compute the plane containing a contour edge and the camera position.
	 * @param {HalfEdge} contourEdge
	 * @returns {Plane|null}
	 */
	computeContourPlane( contourEdge ) {

		const origin = contourEdge.origin;
		const dest = contourEdge.vertex;

		if ( ! origin || ! dest ) return null;

		// Edge vector
		_edgeVec.subVectors( dest.worldPosition, origin.worldPosition );

		// Vector from edge to camera
		_toCamera.subVectors( this.cameraPosition, origin.worldPosition );

		// Plane normal is cross product
		_planeNormal.crossVectors( _edgeVec, _toCamera );

		if ( _planeNormal.lengthSq() < this.epsilon ) return null;

		_planeNormal.normalize();

		// Create plane
		const plane = new Plane();
		plane.setFromNormalAndCoplanarPoint( _planeNormal, origin.worldPosition );

		return plane;

	}

	/**
	 * Cut faces that intersect a plane.
	 * @param {Plane} plane
	 * @param {HalfEdge} sourceEdge - The contour edge that generated this plane
	 */
	cutFacesAlongPlane( plane, sourceEdge ) {

		// Find faces that cross the plane (excluding the source face)
		const facesToCut = [];

		for ( const face of this.mesh.faces ) {

			if ( ! face.isFrontFacing ) continue;
			if ( face === sourceEdge.face ) continue;
			if ( sourceEdge.twin && face === sourceEdge.twin.face ) continue;

			// Check if face crosses plane
			const classification = this.classifyFace( face, plane );

			if ( classification === 'crossing' ) {

				facesToCut.push( face );

			}

		}

		// Cut each crossing face
		for ( const face of facesToCut ) {

			this.cutFaceWithPlane( face, plane );

		}

	}

	/**
	 * Classify a face relative to a plane.
	 * @param {HEFace} face
	 * @param {Plane} plane
	 * @returns {'front'|'back'|'coplanar'|'crossing'}
	 */
	classifyFace( face, plane ) {

		let front = 0, back = 0, coplanar = 0;

		for ( const vertex of face.vertices() ) {

			const dist = plane.distanceToPoint( vertex.worldPosition );

			if ( dist > this.epsilon ) {

				front ++;

			} else if ( dist < - this.epsilon ) {

				back ++;

			} else {

				coplanar ++;

			}

		}

		if ( front > 0 && back > 0 ) return 'crossing';
		if ( front > 0 ) return 'front';
		if ( back > 0 ) return 'back';
		return 'coplanar';

	}

	/**
	 * Cut a face with a plane, creating new faces.
	 * @param {HEFace} face
	 * @param {Plane} plane
	 */
	cutFaceWithPlane( face, plane ) {

		const vertices = face.getVertices();
		if ( vertices.length !== 3 ) return; // Only handle triangles

		// Classify vertices
		const distances = vertices.map( v => plane.distanceToPoint( v.worldPosition ) );
		const sides = distances.map( d => {

			if ( d > this.epsilon ) return 1; // front
			if ( d < - this.epsilon ) return - 1; // back
			return 0; // on plane

		} );

		// Find edges that cross the plane
		const crossings = [];

		for ( let i = 0; i < 3; i ++ ) {

			const j = ( i + 1 ) % 3;

			if ( sides[ i ] !== 0 && sides[ j ] !== 0 && sides[ i ] !== sides[ j ] ) {

				// Edge crosses plane
				const t = distances[ i ] / ( distances[ i ] - distances[ j ] );
				crossings.push( { edge: i, t: t } );

			} else if ( sides[ i ] === 0 && sides[ j ] !== 0 ) {

				// Vertex i is on plane
				crossings.push( { edge: i, t: 0, vertexOnPlane: i } );

			} else if ( sides[ j ] === 0 && sides[ i ] !== 0 ) {

				// Vertex j is on plane
				crossings.push( { edge: i, t: 1, vertexOnPlane: j } );

			}

		}

		// Need exactly 2 crossing points to cut
		if ( crossings.length !== 2 ) return;

		// Get the half-edges for the crossing edges
		const halfEdges = [ ...face.halfEdges() ];

		// Find or create vertices at crossing points
		const cutVertices = crossings.map( crossing => {

			if ( crossing.vertexOnPlane !== undefined ) {

				return vertices[ crossing.vertexOnPlane ];

			}

			// Split the edge
			const he = halfEdges[ crossing.edge ];
			return this.mesh.splitEdge( he, crossing.t );

		} );

		// Now split the face using the two cut vertices
		if ( cutVertices[ 0 ] && cutVertices[ 1 ] && cutVertices[ 0 ] !== cutVertices[ 1 ] ) {

			const newEdge = this.mesh.splitFace( face, cutVertices[ 0 ], cutVertices[ 1 ] );

			if ( newEdge ) {

				// Mark as cut edge (not a contour)
				newEdge.isCutEdge = true;
				if ( newEdge.twin ) newEdge.twin.isCutEdge = true;

			}

		}

	}

	/**
	 * Build regions using flood fill from unassigned faces.
	 */
	buildRegions() {

		this.regions.clear();
		let regionId = 0;

		// Reset all region IDs
		for ( const face of this.mesh.faces ) {

			face.regionId = - 1;

		}

		// Flood fill from each unassigned front-facing face
		for ( const face of this.mesh.faces ) {

			if ( face.regionId >= 0 || ! face.isFrontFacing ) continue;

			const region = new Region( regionId );
			const stack = [ face ];

			while ( stack.length > 0 ) {

				const current = stack.pop();
				if ( current.regionId >= 0 ) continue;

				current.regionId = regionId;
				region.faces.add( current );

				// Check adjacent faces
				for ( const he of current.halfEdges() ) {

					// Don't cross contours or cuts
					if ( he.isContour || he.isCutEdge ) continue;
					if ( ! he.twin || ! he.twin.face ) continue;

					const neighbor = he.twin.face;
					if ( neighbor.regionId < 0 && neighbor.isFrontFacing ) {

						stack.push( neighbor );

					}

				}

			}

			this.regions.set( regionId, region );
			regionId ++;

		}

	}

	/**
	 * Compute properties for all regions.
	 */
	computeRegionProperties() {

		for ( const region of this.regions.values() ) {

			region.computeCentroid();
			region.computeCentroid2D();
			region.computeAverageDepth();
			region.computeBoundary();
			region.computeMaterial();

		}

	}

	/**
	 * Get contour edges as chains for rendering.
	 * @returns {Array<Array<{x: number, y: number}>>} Array of polylines in screen space
	 */
	getContourChains() {

		const chains = [];
		const processedEdges = new Set();

		for ( const startEdge of this.contourEdges ) {

			if ( processedEdges.has( startEdge ) ) continue;

			const chain = [];
			let current = startEdge;

			// Trace forward
			while ( current && ! processedEdges.has( current ) ) {

				processedEdges.add( current );

				const origin = current.origin;
				if ( origin && chain.length === 0 ) {

					chain.push( {
						x: origin.screenPosition.x,
						y: origin.screenPosition.y
					} );

				}

				if ( current.vertex ) {

					chain.push( {
						x: current.vertex.screenPosition.x,
						y: current.vertex.screenPosition.y
					} );

				}

				// Find next contour edge
				current = this.findNextContourEdge( current );

			}

			if ( chain.length > 1 ) {

				chains.push( chain );

			}

		}

		return chains;

	}

	/**
	 * Find the next contour edge in a chain.
	 * @param {HalfEdge} edge
	 * @returns {HalfEdge|null}
	 */
	findNextContourEdge( edge ) {

		const vertex = edge.vertex;
		if ( ! vertex ) return null;

		// Look for another contour edge starting from this vertex
		for ( const he of vertex.outgoingHalfEdges() ) {

			if ( he !== edge && he.isContour && he.face && he.face.isFrontFacing ) {

				return he;

			}

		}

		return null;

	}

}

export { ViewMapBuilder, Region };
