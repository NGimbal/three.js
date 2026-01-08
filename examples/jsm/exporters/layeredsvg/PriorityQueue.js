/**
 * A min-heap based priority queue for efficient Dijkstra's algorithm.
 * Elements with lower priority values are dequeued first.
 */
class PriorityQueue {

	/**
	 * Create a new priority queue.
	 * @param {Function} [comparator] - Comparison function (a, b) => number.
	 *                                  Returns negative if a has higher priority (comes first).
	 *                                  Defaults to (a, b) => a.priority - b.priority
	 */
	constructor( comparator = null ) {

		this.heap = [];
		this.comparator = comparator || ( ( a, b ) => a.priority - b.priority );

	}

	/**
	 * Get the number of elements in the queue.
	 * @returns {number}
	 */
	get size() {

		return this.heap.length;

	}

	/**
	 * Check if the queue is empty.
	 * @returns {boolean}
	 */
	isEmpty() {

		return this.heap.length === 0;

	}

	/**
	 * Add an element to the queue.
	 * @param {*} element
	 */
	push( element ) {

		this.heap.push( element );
		this._bubbleUp( this.heap.length - 1 );

	}

	/**
	 * Remove and return the highest priority element.
	 * @returns {*} The element with highest priority (lowest priority value)
	 */
	pop() {

		if ( this.isEmpty() ) return undefined;

		const result = this.heap[ 0 ];
		const last = this.heap.pop();

		if ( this.heap.length > 0 ) {

			this.heap[ 0 ] = last;
			this._bubbleDown( 0 );

		}

		return result;

	}

	/**
	 * Return the highest priority element without removing it.
	 * @returns {*}
	 */
	peek() {

		return this.heap[ 0 ];

	}

	/**
	 * Clear all elements from the queue.
	 */
	clear() {

		this.heap = [];

	}

	/**
	 * Update an element's position in the heap after its priority changed.
	 * This is O(n) to find the element, then O(log n) to reposition.
	 * For better performance with frequent updates, consider using a indexed heap.
	 * @param {*} element - The element to update
	 * @param {Function} [match] - Optional function to match the element (default: ===)
	 * @returns {boolean} True if element was found and updated
	 */
	update( element, match = null ) {

		const matchFn = match || ( ( e ) => e === element );
		const index = this.heap.findIndex( matchFn );

		if ( index === - 1 ) return false;

		// Try both directions
		this._bubbleUp( index );
		this._bubbleDown( index );

		return true;

	}

	/**
	 * Check if an element exists in the queue.
	 * @param {*} element
	 * @param {Function} [match] - Optional function to match the element
	 * @returns {boolean}
	 */
	contains( element, match = null ) {

		const matchFn = match || ( ( e ) => e === element );
		return this.heap.some( matchFn );

	}

	/**
	 * Convert the queue to an array (does not modify the queue).
	 * Note: The array is NOT sorted by priority.
	 * @returns {Array}
	 */
	toArray() {

		return [ ...this.heap ];

	}

	/**
	 * Internal: Move element up the heap to restore heap property.
	 * @param {number} index
	 */
	_bubbleUp( index ) {

		const element = this.heap[ index ];

		while ( index > 0 ) {

			const parentIndex = Math.floor( ( index - 1 ) / 2 );
			const parent = this.heap[ parentIndex ];

			if ( this.comparator( element, parent ) >= 0 ) break;

			this.heap[ index ] = parent;
			index = parentIndex;

		}

		this.heap[ index ] = element;

	}

	/**
	 * Internal: Move element down the heap to restore heap property.
	 * @param {number} index
	 */
	_bubbleDown( index ) {

		const length = this.heap.length;
		const element = this.heap[ index ];

		while ( true ) {

			const leftIndex = 2 * index + 1;
			const rightIndex = 2 * index + 2;
			let smallest = index;

			if ( leftIndex < length &&
				this.comparator( this.heap[ leftIndex ], this.heap[ smallest ] ) < 0 ) {

				smallest = leftIndex;

			}

			if ( rightIndex < length &&
				this.comparator( this.heap[ rightIndex ], this.heap[ smallest ] ) < 0 ) {

				smallest = rightIndex;

			}

			if ( smallest === index ) break;

			this.heap[ index ] = this.heap[ smallest ];
			this.heap[ smallest ] = element;
			index = smallest;

		}

	}

}

/**
 * An indexed priority queue that supports O(log n) decrease-key operations.
 * Elements must have a unique 'id' property.
 */
class IndexedPriorityQueue {

	/**
	 * Create a new indexed priority queue.
	 * @param {Function} [comparator] - Comparison function (a, b) => number
	 */
	constructor( comparator = null ) {

		this.heap = [];
		this.indexMap = new Map(); // id -> heap index
		this.comparator = comparator || ( ( a, b ) => a.priority - b.priority );

	}

	/**
	 * Get the number of elements in the queue.
	 * @returns {number}
	 */
	get size() {

		return this.heap.length;

	}

	/**
	 * Check if the queue is empty.
	 * @returns {boolean}
	 */
	isEmpty() {

		return this.heap.length === 0;

	}

	/**
	 * Add an element to the queue.
	 * @param {*} element - Must have an 'id' property
	 */
	push( element ) {

		if ( this.indexMap.has( element.id ) ) {

			// Element already exists, update it
			this.decreaseKey( element.id, element );
			return;

		}

		const index = this.heap.length;
		this.heap.push( element );
		this.indexMap.set( element.id, index );
		this._bubbleUp( index );

	}

	/**
	 * Remove and return the highest priority element.
	 * @returns {*}
	 */
	pop() {

		if ( this.isEmpty() ) return undefined;

		const result = this.heap[ 0 ];
		this.indexMap.delete( result.id );

		const last = this.heap.pop();

		if ( this.heap.length > 0 ) {

			this.heap[ 0 ] = last;
			this.indexMap.set( last.id, 0 );
			this._bubbleDown( 0 );

		}

		return result;

	}

	/**
	 * Return the highest priority element without removing it.
	 * @returns {*}
	 */
	peek() {

		return this.heap[ 0 ];

	}

	/**
	 * Check if an element with the given id exists.
	 * @param {*} id
	 * @returns {boolean}
	 */
	has( id ) {

		return this.indexMap.has( id );

	}

	/**
	 * Get an element by its id.
	 * @param {*} id
	 * @returns {*}
	 */
	get( id ) {

		const index = this.indexMap.get( id );
		return index !== undefined ? this.heap[ index ] : undefined;

	}

	/**
	 * Update an element with a new (lower) priority.
	 * This is the key operation for Dijkstra's algorithm.
	 * @param {*} id - The id of the element to update
	 * @param {*} newElement - The new element (must have same id)
	 * @returns {boolean} True if element was found and updated
	 */
	decreaseKey( id, newElement ) {

		const index = this.indexMap.get( id );
		if ( index === undefined ) return false;

		const oldElement = this.heap[ index ];

		// Only update if new priority is better (smaller)
		if ( this.comparator( newElement, oldElement ) >= 0 ) return false;

		this.heap[ index ] = newElement;
		this._bubbleUp( index );

		return true;

	}

	/**
	 * Clear all elements from the queue.
	 */
	clear() {

		this.heap = [];
		this.indexMap.clear();

	}

	/**
	 * Internal: Move element up the heap.
	 * @param {number} index
	 */
	_bubbleUp( index ) {

		const element = this.heap[ index ];

		while ( index > 0 ) {

			const parentIndex = Math.floor( ( index - 1 ) / 2 );
			const parent = this.heap[ parentIndex ];

			if ( this.comparator( element, parent ) >= 0 ) break;

			this.heap[ index ] = parent;
			this.indexMap.set( parent.id, index );
			index = parentIndex;

		}

		this.heap[ index ] = element;
		this.indexMap.set( element.id, index );

	}

	/**
	 * Internal: Move element down the heap.
	 * @param {number} index
	 */
	_bubbleDown( index ) {

		const length = this.heap.length;
		const element = this.heap[ index ];

		while ( true ) {

			const leftIndex = 2 * index + 1;
			const rightIndex = 2 * index + 2;
			let smallest = index;

			if ( leftIndex < length &&
				this.comparator( this.heap[ leftIndex ], this.heap[ smallest ] ) < 0 ) {

				smallest = leftIndex;

			}

			if ( rightIndex < length &&
				this.comparator( this.heap[ rightIndex ], this.heap[ smallest ] ) < 0 ) {

				smallest = rightIndex;

			}

			if ( smallest === index ) break;

			const smallestElement = this.heap[ smallest ];
			this.heap[ index ] = smallestElement;
			this.indexMap.set( smallestElement.id, index );

			this.heap[ smallest ] = element;
			this.indexMap.set( element.id, smallest );

			index = smallest;

		}

	}

}

export { PriorityQueue, IndexedPriorityQueue };
