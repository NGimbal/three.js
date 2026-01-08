import { Vector3, Vector4, Matrix4, Matrix3 } from 'three';

/**
 * Half-edge mesh data structure for efficient mesh traversal and manipulation.
 *
 * In this structure:
 * - Each edge is represented by two directed half-edges (twins)
 * - Each half-edge knows its destination vertex, face, next/prev in face loop, and twin
 * - Vertices store one outgoing half-edge
 * - Faces store one half-edge
 *
 * This enables O(1) adjacency queries and efficient mesh cutting operations.
 */

/**
 * A directed half-edge in the mesh.
 */
class HalfEdge {

	constructor() {

		/** @type {number} Unique identifier */
		this.id = - 1;

		/** @type {HEVertex} The vertex this half-edge points TO */
		this.vertex = null;

		/** @type {HEFace} The face this half-edge belongs to (null for boundary) */
		this.face = null;

		/** @type {HalfEdge} Next half-edge in face loop (counter-clockwise) */
		this.next = null;

		/** @type {HalfEdge} Previous half-edge in face loop */
		this.prev = null;

		/** @type {HalfEdge} Opposite half-edge (null for boundary edges) */
		this.twin = null;

		/** @type {number} Region ID for constant visibility regions */
		this.regionId = - 1;

		/** @type {boolean} Whether this edge is a contour/silhouette edge */
		this.isContour = false;

		/** @type {boolean} Whether this edge was created by a cut */
		this.isCutEdge = false;

	}

	/**
	 * Get the vertex this half-edge originates FROM.
	 * @returns {HEVertex}
	 */
	get origin() {

		return this.prev ? this.prev.vertex : null;

	}

	/**
	 * Check if this is a boundary edge (no twin).
	 * @returns {boolean}
	 */
	get isBoundary() {

		return this.twin === null;

	}

	/**
	 * Get the edge vector (from origin to destination).
	 * @param {Vector3} target - Target vector to store result
	 * @returns {Vector3}
	 */
	getEdgeVector( target ) {

		const origin = this.origin;
		if ( ! origin || ! this.vertex ) return target.set( 0, 0, 0 );
		return target.subVectors( this.vertex.position, origin.position );

	}

	/**
	 * Get the midpoint of this edge.
	 * @param {Vector3} target - Target vector to store result
	 * @returns {Vector3}
	 */
	getMidpoint( target ) {

		const origin = this.origin;
		if ( ! origin || ! this.vertex ) return target.set( 0, 0, 0 );
		return target.addVectors( origin.position, this.vertex.position ).multiplyScalar( 0.5 );

	}

	/**
	 * Get the length of this edge.
	 * @returns {number}
	 */
	getLength() {

		const origin = this.origin;
		if ( ! origin || ! this.vertex ) return 0;
		return origin.position.distanceTo( this.vertex.position );

	}

}

/**
 * A vertex in the half-edge mesh.
 */
class HEVertex {

	constructor( x = 0, y = 0, z = 0 ) {

		/** @type {number} Unique identifier */
		this.id = - 1;

		/** @type {Vector3} Position in local space */
		this.position = new Vector3( x, y, z );

		/** @type {Vector3} Position in world space */
		this.worldPosition = new Vector3();

		/** @type {Vector4} Position in screen space (after projection) */
		this.screenPosition = new Vector4();

		/** @type {Vector3} Vertex normal (averaged from adjacent faces) */
		this.normal = new Vector3();

		/** @type {HalfEdge} One outgoing half-edge from this vertex */
		this.halfEdge = null;

		/** @type {number} Region ID assignment */
		this.regionId = - 1;

		/** @type {number} Layer ID assignment */
		this.layerId = - 1;

		/** @type {number} Distance field value (for geodesic computation) */
		this.distance = Infinity;

		/** @type {string} Source type for distance field ('occluder'|'occludee') */
		this.distanceSource = null;

	}

	/**
	 * Check if this vertex is on the mesh boundary.
	 * @returns {boolean}
	 */
	get isBoundary() {

		if ( ! this.halfEdge ) return true;

		let he = this.halfEdge;
		do {

			if ( he.isBoundary ) return true;
			he = he.twin ? he.twin.next : null;

		} while ( he && he !== this.halfEdge );

		return false;

	}

	/**
	 * Iterate over all outgoing half-edges from this vertex.
	 * @yields {HalfEdge}
	 */
	* outgoingHalfEdges() {

		if ( ! this.halfEdge ) return;

		let he = this.halfEdge;
		do {

			yield he;
			// Move to next outgoing edge by going to twin, then next
			if ( he.twin ) {

				he = he.twin.next;

			} else {

				// Hit boundary, need to go backwards to find other edges
				break;

			}

		} while ( he !== this.halfEdge );

		// If we hit a boundary, also traverse backwards
		if ( he !== this.halfEdge && this.halfEdge.prev && this.halfEdge.prev.twin ) {

			he = this.halfEdge.prev.twin;
			while ( he ) {

				yield he;
				if ( he.prev && he.prev.twin ) {

					he = he.prev.twin;

				} else {

					break;

				}

			}

		}

	}

	/**
	 * Iterate over all neighboring vertices.
	 * @yields {HEVertex}
	 */
	* neighbors() {

		for ( const he of this.outgoingHalfEdges() ) {

			if ( he.vertex ) yield he.vertex;

		}

	}

	/**
	 * Iterate over all adjacent faces.
	 * @yields {HEFace}
	 */
	* adjacentFaces() {

		for ( const he of this.outgoingHalfEdges() ) {

			if ( he.face ) yield he.face;

		}

	}

	/**
	 * Compute vertex normal by averaging adjacent face normals.
	 * @returns {Vector3}
	 */
	computeNormal() {

		this.normal.set( 0, 0, 0 );
		let count = 0;

		for ( const face of this.adjacentFaces() ) {

			this.normal.add( face.normal );
			count ++;

		}

		if ( count > 0 ) {

			this.normal.divideScalar( count ).normalize();

		}

		return this.normal;

	}

	/**
	 * Get the valence (number of edges) of this vertex.
	 * @returns {number}
	 */
	getValence() {

		let count = 0;
		for ( const _ of this.outgoingHalfEdges() ) {

			count ++;

		}

		return count;

	}

}

/**
 * A face (triangle) in the half-edge mesh.
 */
class HEFace {

	constructor() {

		/** @type {number} Unique identifier */
		this.id = - 1;

		/** @type {HalfEdge} One half-edge of this face */
		this.halfEdge = null;

		/** @type {Vector3} Face normal (world space) */
		this.normal = new Vector3();

		/** @type {Vector3} Face centroid (world space) */
		this.centroid = new Vector3();

		/** @type {boolean} Whether face is front-facing to camera */
		this.isFrontFacing = true;

		/** @type {number} Region ID for constant visibility */
		this.regionId = - 1;

		/** @type {number} Layer ID for final output */
		this.layerId = - 1;

		/** @type {number} Original material index */
		this.materialIndex = 0;

		/** @type {*} Reference to original material */
		this.material = null;

	}

	/**
	 * Iterate over all half-edges of this face.
	 * @yields {HalfEdge}
	 */
	* halfEdges() {

		if ( ! this.halfEdge ) return;

		let he = this.halfEdge;
		do {

			yield he;
			he = he.next;

		} while ( he && he !== this.halfEdge );

	}

	/**
	 * Iterate over all vertices of this face.
	 * @yields {HEVertex}
	 */
	* vertices() {

		for ( const he of this.halfEdges() ) {

			if ( he.vertex ) yield he.vertex;

		}

	}

	/**
	 * Get vertices as array.
	 * @returns {HEVertex[]}
	 */
	getVertices() {

		return [ ...this.vertices() ];

	}

	/**
	 * Iterate over adjacent faces (sharing an edge).
	 * @yields {HEFace}
	 */
	* adjacentFaces() {

		for ( const he of this.halfEdges() ) {

			if ( he.twin && he.twin.face ) {

				yield he.twin.face;

			}

		}

	}

	/**
	 * Compute and store the face normal.
	 * @returns {Vector3}
	 */
	computeNormal() {

		const vertices = this.getVertices();
		if ( vertices.length < 3 ) return this.normal.set( 0, 0, 1 );

		const v0 = vertices[ 0 ].position;
		const v1 = vertices[ 1 ].position;
		const v2 = vertices[ 2 ].position;

		_edge1.subVectors( v1, v0 );
		_edge2.subVectors( v2, v0 );
		this.normal.crossVectors( _edge1, _edge2 ).normalize();

		return this.normal;

	}

	/**
	 * Compute and store the face centroid.
	 * @returns {Vector3}
	 */
	computeCentroid() {

		this.centroid.set( 0, 0, 0 );
		let count = 0;

		for ( const vertex of this.vertices() ) {

			this.centroid.add( vertex.worldPosition );
			count ++;

		}

		if ( count > 0 ) {

			this.centroid.divideScalar( count );

		}

		return this.centroid;

	}

	/**
	 * Get the area of this face.
	 * @returns {number}
	 */
	getArea() {

		const vertices = this.getVertices();
		if ( vertices.length < 3 ) return 0;

		const v0 = vertices[ 0 ].position;
		const v1 = vertices[ 1 ].position;
		const v2 = vertices[ 2 ].position;

		_edge1.subVectors( v1, v0 );
		_edge2.subVectors( v2, v0 );
		_cross.crossVectors( _edge1, _edge2 );

		return _cross.length() * 0.5;

	}

	/**
	 * Check if this face contains a specific vertex.
	 * @param {HEVertex} vertex
	 * @returns {boolean}
	 */
	containsVertex( vertex ) {

		for ( const v of this.vertices() ) {

			if ( v === vertex ) return true;

		}

		return false;

	}

	/**
	 * Get the half-edge that points to a specific vertex.
	 * @param {HEVertex} vertex
	 * @returns {HalfEdge|null}
	 */
	getHalfEdgeTo( vertex ) {

		for ( const he of this.halfEdges() ) {

			if ( he.vertex === vertex ) return he;

		}

		return null;

	}

}

// Reusable vectors for computations
const _edge1 = new Vector3();
const _edge2 = new Vector3();
const _cross = new Vector3();
const _tempVec = new Vector3();

/**
 * Half-edge mesh data structure.
 * Provides efficient mesh traversal and supports cutting operations.
 */
class HalfEdgeMesh {

	constructor() {

		/** @type {HEVertex[]} All vertices in the mesh */
		this.vertices = [];

		/** @type {HalfEdge[]} All half-edges in the mesh */
		this.halfEdges = [];

		/** @type {HEFace[]} All faces in the mesh */
		this.faces = [];

		/** @type {Map<string, HalfEdge>} Edge lookup by vertex pair hash */
		this.edgeMap = new Map();

		/** @type {Matrix4} World transform matrix */
		this.matrixWorld = new Matrix4();

		/** @type {Matrix3} Normal transform matrix */
		this.normalMatrix = new Matrix3();

		/** @type {Map<number, Set<HEFace>>} Region ID to faces mapping */
		this.regions = new Map();

		/** @type {number} Next available ID counters */
		this._nextVertexId = 0;
		this._nextHalfEdgeId = 0;
		this._nextFaceId = 0;

	}

	/**
	 * Build half-edge mesh from a three.js BufferGeometry.
	 * @param {BufferGeometry} geometry - Source geometry
	 * @param {Matrix4} [matrixWorld] - World transformation matrix
	 * @param {Material|Material[]} [material] - Material(s) for the mesh
	 * @returns {HalfEdgeMesh} this
	 */
	fromBufferGeometry( geometry, matrixWorld = new Matrix4(), material = null ) {

		this.clear();
		this.matrixWorld.copy( matrixWorld );
		this.normalMatrix.getNormalMatrix( matrixWorld );

		const positionAttr = geometry.getAttribute( 'position' );
		if ( ! positionAttr ) {

			console.error( 'HalfEdgeMesh: Geometry has no position attribute' );
			return this;

		}

		const indexAttr = geometry.getIndex();
		const groups = geometry.groups;
		const isMultiMaterial = Array.isArray( material );

		// Build vertex array
		const vertexCount = positionAttr.count;
		const vertexMap = new Map(); // hash -> vertex index for welding

		for ( let i = 0; i < vertexCount; i ++ ) {

			const x = positionAttr.getX( i );
			const y = positionAttr.getY( i );
			const z = positionAttr.getZ( i );

			// Create vertex
			const vertex = this.createVertex( x, y, z );

			// Transform to world space
			vertex.worldPosition.copy( vertex.position ).applyMatrix4( matrixWorld );

		}

		// Build faces and half-edges
		const faceCount = indexAttr ? indexAttr.count / 3 : vertexCount / 3;

		const getMaterial = ( faceIndex ) => {

			if ( ! material ) return null;
			if ( ! isMultiMaterial ) return material;

			// Find group for this face
			const vertexIndex = faceIndex * 3;
			for ( const group of groups ) {

				if ( vertexIndex >= group.start && vertexIndex < group.start + group.count ) {

					return material[ group.materialIndex ] || material[ 0 ];

				}

			}

			return material[ 0 ];

		};

		for ( let f = 0; f < faceCount; f ++ ) {

			let i0, i1, i2;

			if ( indexAttr ) {

				i0 = indexAttr.getX( f * 3 );
				i1 = indexAttr.getX( f * 3 + 1 );
				i2 = indexAttr.getX( f * 3 + 2 );

			} else {

				i0 = f * 3;
				i1 = f * 3 + 1;
				i2 = f * 3 + 2;

			}

			const v0 = this.vertices[ i0 ];
			const v1 = this.vertices[ i1 ];
			const v2 = this.vertices[ i2 ];

			// Skip degenerate triangles
			if ( v0 === v1 || v1 === v2 || v2 === v0 ) continue;

			this.createFace( v0, v1, v2, getMaterial( f ) );

		}

		// Link twin half-edges
		this.linkTwins();

		// Compute face normals and centroids
		for ( const face of this.faces ) {

			face.computeNormal();
			face.normal.applyMatrix3( this.normalMatrix ).normalize();
			face.computeCentroid();

		}

		// Compute vertex normals
		for ( const vertex of this.vertices ) {

			vertex.computeNormal();

		}

		return this;

	}

	/**
	 * Clear all mesh data.
	 */
	clear() {

		this.vertices = [];
		this.halfEdges = [];
		this.faces = [];
		this.edgeMap.clear();
		this.regions.clear();
		this._nextVertexId = 0;
		this._nextHalfEdgeId = 0;
		this._nextFaceId = 0;

	}

	/**
	 * Create a new vertex.
	 * @param {number} x
	 * @param {number} y
	 * @param {number} z
	 * @returns {HEVertex}
	 */
	createVertex( x, y, z ) {

		const vertex = new HEVertex( x, y, z );
		vertex.id = this._nextVertexId ++;
		this.vertices.push( vertex );
		return vertex;

	}

	/**
	 * Create a new half-edge.
	 * @returns {HalfEdge}
	 */
	createHalfEdge() {

		const he = new HalfEdge();
		he.id = this._nextHalfEdgeId ++;
		this.halfEdges.push( he );
		return he;

	}

	/**
	 * Create a new face from three vertices.
	 * @param {HEVertex} v0
	 * @param {HEVertex} v1
	 * @param {HEVertex} v2
	 * @param {*} [material]
	 * @returns {HEFace}
	 */
	createFace( v0, v1, v2, material = null ) {

		const face = new HEFace();
		face.id = this._nextFaceId ++;
		face.material = material;
		this.faces.push( face );

		// Create three half-edges
		const he0 = this.createHalfEdge();
		const he1 = this.createHalfEdge();
		const he2 = this.createHalfEdge();

		// Set vertices (each half-edge points TO its vertex)
		he0.vertex = v1;
		he1.vertex = v2;
		he2.vertex = v0;

		// Link in face loop
		he0.next = he1; he0.prev = he2;
		he1.next = he2; he1.prev = he0;
		he2.next = he0; he2.prev = he1;

		// Set face reference
		he0.face = face;
		he1.face = face;
		he2.face = face;

		// Set face's half-edge
		face.halfEdge = he0;

		// Set vertex half-edge references (if not already set)
		if ( ! v0.halfEdge ) v0.halfEdge = he0;
		if ( ! v1.halfEdge ) v1.halfEdge = he1;
		if ( ! v2.halfEdge ) v2.halfEdge = he2;

		// Add to edge map for twin linking
		this.addToEdgeMap( he0, v0, v1 );
		this.addToEdgeMap( he1, v1, v2 );
		this.addToEdgeMap( he2, v2, v0 );

		return face;

	}

	/**
	 * Add half-edge to edge map for twin linking.
	 * @param {HalfEdge} he
	 * @param {HEVertex} from
	 * @param {HEVertex} to
	 */
	addToEdgeMap( he, from, to ) {

		const key = this.getEdgeKey( from.id, to.id );
		this.edgeMap.set( key, he );

	}

	/**
	 * Get edge key for vertex pair.
	 * @param {number} id1
	 * @param {number} id2
	 * @returns {string}
	 */
	getEdgeKey( id1, id2 ) {

		return `${id1}_${id2}`;

	}

	/**
	 * Link twin half-edges after all faces are created.
	 */
	linkTwins() {

		for ( const he of this.halfEdges ) {

			if ( he.twin ) continue;

			const from = he.vertex;
			const to = he.origin;

			if ( ! from || ! to ) continue;

			// Look for opposite half-edge
			const twinKey = this.getEdgeKey( from.id, to.id );
			const twin = this.edgeMap.get( twinKey );

			if ( twin && twin !== he ) {

				he.twin = twin;
				twin.twin = he;

			}

		}

	}

	/**
	 * Get all boundary half-edges (those without twins).
	 * @returns {HalfEdge[]}
	 */
	getBoundaryEdges() {

		return this.halfEdges.filter( he => he.isBoundary );

	}

	/**
	 * Check if the mesh is manifold.
	 * A mesh is manifold if every edge has at most 2 adjacent faces.
	 * @returns {boolean}
	 */
	isManifold() {

		const edgeCount = new Map();

		for ( const he of this.halfEdges ) {

			const from = he.origin;
			const to = he.vertex;
			if ( ! from || ! to ) continue;

			const key = from.id < to.id
				? `${from.id}_${to.id}`
				: `${to.id}_${from.id}`;

			edgeCount.set( key, ( edgeCount.get( key ) || 0 ) + 1 );

		}

		for ( const count of edgeCount.values() ) {

			if ( count > 2 ) return false;

		}

		return true;

	}

	/**
	 * Check if the mesh is closed (no boundary edges).
	 * @returns {boolean}
	 */
	isClosed() {

		return this.getBoundaryEdges().length === 0;

	}

	/**
	 * Get the half-edge from vertex v1 to vertex v2.
	 * @param {HEVertex} v1
	 * @param {HEVertex} v2
	 * @returns {HalfEdge|null}
	 */
	getHalfEdge( v1, v2 ) {

		const key = this.getEdgeKey( v1.id, v2.id );
		return this.edgeMap.get( key ) || null;

	}

	/**
	 * Split an edge by inserting a new vertex at parameter t.
	 * @param {HalfEdge} halfEdge - The half-edge to split
	 * @param {number} t - Parameter [0,1] along the edge
	 * @returns {HEVertex} The newly created vertex
	 */
	splitEdge( halfEdge, t ) {

		const v1 = halfEdge.origin;
		const v2 = halfEdge.vertex;

		if ( ! v1 || ! v2 ) return null;

		// Create new vertex at interpolated position
		const newPos = new Vector3().lerpVectors( v1.position, v2.position, t );
		const newVertex = this.createVertex( newPos.x, newPos.y, newPos.z );

		// Interpolate world position
		newVertex.worldPosition.lerpVectors( v1.worldPosition, v2.worldPosition, t );

		// Split the half-edge
		this._splitHalfEdge( halfEdge, newVertex );

		// Split the twin if it exists
		if ( halfEdge.twin ) {

			this._splitHalfEdge( halfEdge.twin, newVertex );

			// Update twin references
			this._updateTwinsAfterSplit( halfEdge, newVertex );

		}

		return newVertex;

	}

	/**
	 * Internal: Split a single half-edge.
	 * @param {HalfEdge} he
	 * @param {HEVertex} newVertex
	 */
	_splitHalfEdge( he, newVertex ) {

		// Create new half-edge from newVertex to original destination
		const newHe = this.createHalfEdge();
		newHe.vertex = he.vertex;
		newHe.face = he.face;
		newHe.next = he.next;
		newHe.prev = he;

		// Update original half-edge
		he.vertex = newVertex;
		he.next.prev = newHe;
		he.next = newHe;

		// Set vertex's half-edge reference
		if ( ! newVertex.halfEdge ) {

			newVertex.halfEdge = newHe;

		}

		// Update edge map
		const origin = he.origin;
		if ( origin ) {

			// Remove old entry
			const oldKey = this.getEdgeKey( origin.id, newHe.vertex.id );
			this.edgeMap.delete( oldKey );

			// Add new entries
			this.addToEdgeMap( he, origin, newVertex );
			this.addToEdgeMap( newHe, newVertex, newHe.vertex );

		}

	}

	/**
	 * Internal: Update twin references after edge split.
	 * @param {HalfEdge} he
	 * @param {HEVertex} newVertex
	 */
	_updateTwinsAfterSplit( he, newVertex ) {

		const twin = he.twin;
		if ( ! twin ) return;

		// Find the new half-edges created by the split
		// he now points to newVertex, he.next points to original destination
		// twin now points to newVertex, twin.next points to original destination (which is he's origin)

		// he: origin -> newVertex
		// he.next: newVertex -> originalDest
		// twin: originalDest -> newVertex (wait, this is reversed)

		// After splitting twin, it should be:
		// twin: ? -> newVertex
		// twin.next: newVertex -> he.origin

		// The twins should be:
		// he <-> twin.next
		// he.next <-> twin

		const heNext = he.next;
		const twinNext = twin.next;

		he.twin = twinNext;
		twinNext.twin = he;

		heNext.twin = twin;
		twin.twin = heNext;

	}

	/**
	 * Split a face by creating an edge between two vertices.
	 * Both vertices must be on the face boundary.
	 * @param {HEFace} face
	 * @param {HEVertex} v1
	 * @param {HEVertex} v2
	 * @returns {HalfEdge} The new half-edge from v1 to v2
	 */
	splitFace( face, v1, v2 ) {

		// Find half-edges ending at v1 and v2
		const he1 = face.getHalfEdgeTo( v1 );
		const he2 = face.getHalfEdgeTo( v2 );

		if ( ! he1 || ! he2 || he1 === he2 ) {

			console.warn( 'HalfEdgeMesh: Cannot split face - invalid vertices' );
			return null;

		}

		// Create new face
		const newFace = new HEFace();
		newFace.id = this._nextFaceId ++;
		newFace.material = face.material;
		this.faces.push( newFace );

		// Create two new half-edges for the splitting edge
		const heNew1 = this.createHalfEdge(); // v1 -> v2 in original face
		const heNew2 = this.createHalfEdge(); // v2 -> v1 in new face

		heNew1.vertex = v2;
		heNew2.vertex = v1;
		heNew1.twin = heNew2;
		heNew2.twin = heNew1;

		// Link new half-edges into face loops
		// Original face keeps: he1 -> heNew1 -> (edges from v2 back to before v1)
		// New face gets: he2 -> heNew2 -> (edges from v1 back to before v2)

		// Store original next pointers
		const he1Next = he1.next;
		const he2Next = he2.next;

		// Update linkage for original face
		he1.next = heNew1;
		heNew1.prev = he1;
		heNew1.next = he2Next;
		he2Next.prev = heNew1;

		// Find the edge that comes before he1 (to complete the new face loop)
		let current = heNew1.next;
		while ( current.next !== he1 && current !== heNew1 ) {

			current = current.next;

		}

		current.next = he1;
		he1.prev = current;

		// Update linkage for new face
		he2.next = heNew2;
		heNew2.prev = he2;
		heNew2.next = he1Next;
		he1Next.prev = heNew2;

		// Find the edge that comes before he2 in the new face
		current = heNew2.next;
		while ( current.next !== he2 && current !== heNew2 ) {

			current = current.next;

		}

		current.next = he2;
		he2.prev = current;

		// Update face references
		heNew1.face = face;
		heNew2.face = newFace;

		// Update all half-edges in new face to point to it
		for ( const he of newFace.halfEdges() ) {

			he.face = newFace;

		}

		// Set face half-edge references
		face.halfEdge = heNew1;
		newFace.halfEdge = heNew2;

		// Recompute normals and centroids
		face.computeNormal();
		face.normal.applyMatrix3( this.normalMatrix ).normalize();
		face.computeCentroid();

		newFace.computeNormal();
		newFace.normal.applyMatrix3( this.normalMatrix ).normalize();
		newFace.computeCentroid();

		// Update edge map
		this.addToEdgeMap( heNew1, v1, v2 );
		this.addToEdgeMap( heNew2, v2, v1 );

		return heNew1;

	}

	/**
	 * Project all vertices to screen space.
	 * @param {Matrix4} viewProjectionMatrix
	 */
	projectVertices( viewProjectionMatrix ) {

		for ( const vertex of this.vertices ) {

			vertex.screenPosition.copy( vertex.worldPosition );
			vertex.screenPosition.w = 1;
			vertex.screenPosition.applyMatrix4( viewProjectionMatrix );

			// Perspective divide
			if ( vertex.screenPosition.w !== 0 ) {

				const invW = 1 / vertex.screenPosition.w;
				vertex.screenPosition.x *= invW;
				vertex.screenPosition.y *= invW;
				vertex.screenPosition.z *= invW;

			}

		}

	}

	/**
	 * Compute front/back facing for all faces relative to camera position.
	 * @param {Vector3} cameraPosition
	 */
	computeFaceVisibility( cameraPosition ) {

		for ( const face of this.faces ) {

			_tempVec.subVectors( cameraPosition, face.centroid );
			face.isFrontFacing = face.normal.dot( _tempVec ) > 0;

		}

	}

	/**
	 * Remove back-facing faces from the mesh.
	 * This modifies the mesh in place.
	 */
	removeBackFaces() {

		const frontFaces = this.faces.filter( f => f.isFrontFacing );

		// Collect half-edges to remove
		const heToRemove = new Set();
		for ( const face of this.faces ) {

			if ( ! face.isFrontFacing ) {

				for ( const he of face.halfEdges() ) {

					heToRemove.add( he );

				}

			}

		}

		// Update twin references
		for ( const he of heToRemove ) {

			if ( he.twin && ! heToRemove.has( he.twin ) ) {

				he.twin.twin = null;

			}

		}

		// Update arrays
		this.faces = frontFaces;
		this.halfEdges = this.halfEdges.filter( he => ! heToRemove.has( he ) );

		// Rebuild edge map
		this.edgeMap.clear();
		for ( const he of this.halfEdges ) {

			const origin = he.origin;
			if ( origin && he.vertex ) {

				this.addToEdgeMap( he, origin, he.vertex );

			}

		}

	}

	/**
	 * Find contour edges (where front-facing meets back-facing or boundary).
	 * @returns {HalfEdge[]}
	 */
	findContourEdges() {

		const contours = [];

		for ( const he of this.halfEdges ) {

			if ( he.isContour ) continue;

			const face = he.face;
			if ( ! face || ! face.isFrontFacing ) continue;

			// Boundary edge on front-facing face
			if ( he.isBoundary ) {

				he.isContour = true;
				contours.push( he );
				continue;

			}

			// Edge between front and back facing
			if ( he.twin && he.twin.face && ! he.twin.face.isFrontFacing ) {

				he.isContour = true;
				contours.push( he );

			}

		}

		return contours;

	}

	/**
	 * Assign faces to regions using flood fill.
	 * Regions are separated by contour edges.
	 * @returns {number} Number of regions created
	 */
	buildRegions() {

		this.regions.clear();
		let regionId = 0;

		// Reset all region IDs
		for ( const face of this.faces ) {

			face.regionId = - 1;

		}

		// Flood fill from each unassigned front-facing face
		for ( const face of this.faces ) {

			if ( face.regionId >= 0 || ! face.isFrontFacing ) continue;

			const region = new Set();
			const stack = [ face ];

			while ( stack.length > 0 ) {

				const current = stack.pop();
				if ( current.regionId >= 0 ) continue;

				current.regionId = regionId;
				region.add( current );

				// Add adjacent faces (not crossing contours)
				for ( const he of current.halfEdges() ) {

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

		return regionId;

	}

	/**
	 * Get statistics about the mesh.
	 * @returns {Object}
	 */
	getStats() {

		return {
			vertices: this.vertices.length,
			halfEdges: this.halfEdges.length,
			faces: this.faces.length,
			boundaryEdges: this.getBoundaryEdges().length,
			isManifold: this.isManifold(),
			isClosed: this.isClosed(),
			regions: this.regions.size
		};

	}

}

export { HalfEdgeMesh, HalfEdge, HEVertex, HEFace };
