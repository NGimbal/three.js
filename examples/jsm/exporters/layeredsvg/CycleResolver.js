/**
 * Cycle detection and resolution for the Adjacency-Occlusion Graph.
 *
 * Uses Tarjan's algorithm to find Strongly Connected Components (SCCs).
 * Oriented cycles in the graph indicate visibility conflicts that require mesh cuts.
 */

/**
 * Represents a strongly connected component.
 */
class SCC {

	/**
	 * @param {number} id - Unique SCC identifier
	 * @param {Set<number>} nodeIds - Node IDs in this SCC
	 */
	constructor( id, nodeIds ) {

		/** @type {number} */
		this.id = id;

		/** @type {Set<number>} Node IDs in this component */
		this.nodeIds = nodeIds;

		/** @type {boolean} Whether this SCC contains occlusion arcs */
		this.hasOcclusionArcs = false;

	}

	/**
	 * Get the size of this SCC.
	 * @returns {number}
	 */
	get size() {

		return this.nodeIds.size;

	}

}

/**
 * Resolves oriented cycles in the Adjacency-Occlusion Graph.
 */
class CycleResolver {

	/**
	 * @param {AdjacencyOcclusionGraph} graph
	 */
	constructor( graph ) {

		/** @type {AdjacencyOcclusionGraph} */
		this.graph = graph;

		/** @type {SCC[]} Strongly connected components */
		this.sccs = [];

		/** @type {Map<number, number>} Node ID -> SCC ID */
		this.nodeToSCC = new Map();

	}

	/**
	 * Find all strongly connected components using Tarjan's algorithm.
	 * @returns {SCC[]}
	 */
	findSCCs() {

		this.sccs = [];
		this.nodeToSCC.clear();

		const index = new Map();
		const lowlink = new Map();
		const onStack = new Set();
		const stack = [];
		let currentIndex = 0;
		let sccId = 0;

		const strongConnect = ( nodeId ) => {

			// Set the depth index for this node
			index.set( nodeId, currentIndex );
			lowlink.set( nodeId, currentIndex );
			currentIndex ++;
			stack.push( nodeId );
			onStack.add( nodeId );

			const node = this.graph.nodes.get( nodeId );
			if ( ! node ) return;

			// Consider successors: both adjacency edges and occlusion arcs
			// For finding oriented cycles, we follow both directions of adjacency
			// but only forward direction of occlusion arcs
			const successors = new Set( [
				...node.adjacent,
				...node.occludes
			] );

			for ( const successorId of successors ) {

				if ( ! index.has( successorId ) ) {

					// Successor has not been visited; recurse
					strongConnect( successorId );
					lowlink.set( nodeId, Math.min( lowlink.get( nodeId ), lowlink.get( successorId ) ) );

				} else if ( onStack.has( successorId ) ) {

					// Successor is in stack and hence in current SCC
					lowlink.set( nodeId, Math.min( lowlink.get( nodeId ), index.get( successorId ) ) );

				}

			}

			// If node is a root node, pop the stack and generate an SCC
			if ( lowlink.get( nodeId ) === index.get( nodeId ) ) {

				const sccNodeIds = new Set();
				let w;

				do {

					w = stack.pop();
					onStack.delete( w );
					sccNodeIds.add( w );
					this.nodeToSCC.set( w, sccId );

				} while ( w !== nodeId );

				const scc = new SCC( sccId, sccNodeIds );

				// Check if this SCC has internal occlusion arcs
				scc.hasOcclusionArcs = this.checkOcclusionArcsInSCC( sccNodeIds );

				this.sccs.push( scc );
				sccId ++;

			}

		};

		// Run Tarjan's algorithm from each unvisited node
		for ( const nodeId of this.graph.nodes.keys() ) {

			if ( ! index.has( nodeId ) ) {

				strongConnect( nodeId );

			}

		}

		return this.sccs;

	}

	/**
	 * Check if an SCC contains internal occlusion arcs.
	 * @param {Set<number>} nodeIds
	 * @returns {boolean}
	 */
	checkOcclusionArcsInSCC( nodeIds ) {

		for ( const nodeId of nodeIds ) {

			const node = this.graph.nodes.get( nodeId );
			if ( ! node ) continue;

			for ( const occludeeId of node.occludes ) {

				if ( nodeIds.has( occludeeId ) ) {

					return true;

				}

			}

		}

		return false;

	}

	/**
	 * Find SCCs that represent conflicts (oriented cycles).
	 * These are SCCs with more than one node OR with internal occlusion arcs.
	 * @returns {SCC[]}
	 */
	findConflictingSCCs() {

		if ( this.sccs.length === 0 ) {

			this.findSCCs();

		}

		return this.sccs.filter( scc =>
			scc.size > 1 && scc.hasOcclusionArcs
		);

	}

	/**
	 * Check if there are any unresolved cycles.
	 * @returns {boolean}
	 */
	hasCycles() {

		const conflicting = this.findConflictingSCCs();
		return conflicting.length > 0;

	}

	/**
	 * Select regions to cut for resolving cycles in an SCC.
	 * Returns the occluder and occludee sets for geodesic distance computation.
	 *
	 * Heuristic: Start with the node that occludes the most other nodes,
	 * then add adjacent occluders that don't neighbor any occludees.
	 *
	 * @param {SCC} scc - The SCC to resolve
	 * @returns {{occluders: Set<number>, occludees: Set<number>}}
	 */
	selectRegionsToCut( scc ) {

		// Find the node with most outgoing occlusion arcs within this SCC
		let maxOccluder = null;
		let maxCount = 0;

		for ( const nodeId of scc.nodeIds ) {

			const node = this.graph.nodes.get( nodeId );
			if ( ! node ) continue;

			// Count occludees within this SCC
			const internalOccludees = [ ...node.occludes ].filter( id => scc.nodeIds.has( id ) );
			const count = internalOccludees.length;

			if ( count > maxCount ) {

				maxCount = count;
				maxOccluder = node;

			}

		}

		if ( ! maxOccluder ) {

			return { occluders: new Set(), occludees: new Set() };

		}

		// Collect all occludees of the max occluder within this SCC
		const occludeeSet = new Set();

		for ( const occludeeId of maxOccluder.occludes ) {

			if ( scc.nodeIds.has( occludeeId ) ) {

				occludeeSet.add( occludeeId );

			}

		}

		// Start with the max occluder
		const occluderSet = new Set( [ maxOccluder.id ] );

		// Add other occluders that:
		// 1. Are in this SCC
		// 2. Have occludees in this SCC
		// 3. Are NOT adjacent to any occludee
		for ( const nodeId of scc.nodeIds ) {

			if ( occluderSet.has( nodeId ) ) continue;

			const node = this.graph.nodes.get( nodeId );
			if ( ! node || ! node.isOccluder ) continue;

			// Check if this node has occludees in the SCC
			const hasInternalOccludees = [ ...node.occludes ].some( id => scc.nodeIds.has( id ) );
			if ( ! hasInternalOccludees ) continue;

			// Check if adjacent to any occludee
			const adjacentToOccludee = [ ...node.adjacent ].some( id => occludeeSet.has( id ) );

			if ( ! adjacentToOccludee ) {

				occluderSet.add( nodeId );

				// Add this node's occludees to the set
				for ( const occludeeId of node.occludes ) {

					if ( scc.nodeIds.has( occludeeId ) ) {

						occludeeSet.add( occludeeId );

					}

				}

			}

		}

		return {
			occluders: occluderSet,
			occludees: occludeeSet
		};

	}

	/**
	 * Get the largest conflicting SCC.
	 * @returns {SCC|null}
	 */
	getLargestConflictingSCC() {

		const conflicting = this.findConflictingSCCs();

		if ( conflicting.length === 0 ) return null;

		return conflicting.reduce( ( largest, scc ) =>
			scc.size > largest.size ? scc : largest
		);

	}

	/**
	 * Resolve cycles by selecting cuts for all conflicting SCCs.
	 * @returns {Array<{scc: SCC, occluders: Set<number>, occludees: Set<number>}>}
	 */
	resolveAllCycles() {

		const results = [];
		const conflicting = this.findConflictingSCCs();

		for ( const scc of conflicting ) {

			const { occluders, occludees } = this.selectRegionsToCut( scc );

			if ( occluders.size > 0 && occludees.size > 0 ) {

				results.push( { scc, occluders, occludees } );

			}

		}

		return results;

	}

	/**
	 * Update after graph modification (e.g., after cuts).
	 * Recomputes SCCs.
	 */
	update() {

		this.sccs = [];
		this.nodeToSCC.clear();
		this.findSCCs();

	}

	/**
	 * Find a simple cycle containing a given node (for debugging).
	 * Uses DFS to find a cycle path.
	 * @param {number} startNodeId
	 * @returns {number[]|null} Array of node IDs forming a cycle, or null
	 */
	findCycleFrom( startNodeId ) {

		const visited = new Set();
		const parent = new Map();

		const dfs = ( nodeId, parentId ) => {

			visited.add( nodeId );
			parent.set( nodeId, parentId );

			const node = this.graph.nodes.get( nodeId );
			if ( ! node ) return null;

			// Follow occlusion arcs (directed)
			for ( const nextId of node.occludes ) {

				if ( nextId === startNodeId && visited.size > 1 ) {

					// Found a cycle back to start
					const cycle = [ startNodeId ];
					let current = nodeId;

					while ( current !== null && current !== startNodeId ) {

						cycle.unshift( current );
						current = parent.get( current );

					}

					return cycle;

				}

				if ( ! visited.has( nextId ) ) {

					const result = dfs( nextId, nodeId );
					if ( result ) return result;

				}

			}

			// Also follow adjacency edges (undirected, but treat as directed for path finding)
			for ( const nextId of node.adjacent ) {

				if ( nextId === parentId ) continue; // Don't go back immediately

				if ( nextId === startNodeId && visited.size > 2 ) {

					// Found a cycle, but need to verify it contains an occlusion arc
					const cycle = [ startNodeId ];
					let current = nodeId;

					while ( current !== null && current !== startNodeId ) {

						cycle.unshift( current );
						current = parent.get( current );

					}

					// Check if cycle contains occlusion
					if ( this.cycleContainsOcclusion( cycle ) ) {

						return cycle;

					}

				}

				if ( ! visited.has( nextId ) ) {

					const result = dfs( nextId, nodeId );
					if ( result ) return result;

				}

			}

			return null;

		};

		return dfs( startNodeId, null );

	}

	/**
	 * Check if a cycle path contains an occlusion arc.
	 * @param {number[]} cycle - Array of node IDs
	 * @returns {boolean}
	 */
	cycleContainsOcclusion( cycle ) {

		for ( let i = 0; i < cycle.length; i ++ ) {

			const currentId = cycle[ i ];
			const nextId = cycle[ ( i + 1 ) % cycle.length ];

			const current = this.graph.nodes.get( currentId );

			if ( current && current.occludes.has( nextId ) ) {

				return true;

			}

		}

		return false;

	}

	/**
	 * Get statistics about cycles.
	 * @returns {Object}
	 */
	getStats() {

		if ( this.sccs.length === 0 ) {

			this.findSCCs();

		}

		const conflicting = this.findConflictingSCCs();

		return {
			totalSCCs: this.sccs.length,
			conflictingSCCs: conflicting.length,
			largestConflictSize: conflicting.reduce( ( max, scc ) => Math.max( max, scc.size ), 0 ),
			totalConflictingNodes: conflicting.reduce( ( sum, scc ) => sum + scc.size, 0 )
		};

	}

}

export { CycleResolver, SCC };
