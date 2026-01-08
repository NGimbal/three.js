/**
 * Fits cubic Bezier splines to polylines for smooth SVG output.
 *
 * Uses an algorithm based on Philip J. Schneider's curve fitting method,
 * which iteratively fits cubic Bezier curves to point sequences and
 * subdivides when the error exceeds a tolerance.
 */

/**
 * A cubic Bezier curve segment.
 */
class BezierSegment {

	/**
	 * @param {{x: number, y: number}} p0 - Start point
	 * @param {{x: number, y: number}} p1 - First control point
	 * @param {{x: number, y: number}} p2 - Second control point
	 * @param {{x: number, y: number}} p3 - End point
	 */
	constructor( p0, p1, p2, p3 ) {

		this.p0 = p0;
		this.p1 = p1;
		this.p2 = p2;
		this.p3 = p3;

	}

	/**
	 * Evaluate the curve at parameter t.
	 * @param {number} t - Parameter [0, 1]
	 * @returns {{x: number, y: number}}
	 */
	evaluate( t ) {

		const t2 = t * t;
		const t3 = t2 * t;
		const mt = 1 - t;
		const mt2 = mt * mt;
		const mt3 = mt2 * mt;

		return {
			x: mt3 * this.p0.x + 3 * mt2 * t * this.p1.x + 3 * mt * t2 * this.p2.x + t3 * this.p3.x,
			y: mt3 * this.p0.y + 3 * mt2 * t * this.p1.y + 3 * mt * t2 * this.p2.y + t3 * this.p3.y
		};

	}

	/**
	 * Get the tangent at parameter t.
	 * @param {number} t
	 * @returns {{x: number, y: number}}
	 */
	tangent( t ) {

		const t2 = t * t;
		const mt = 1 - t;
		const mt2 = mt * mt;

		return {
			x: 3 * mt2 * ( this.p1.x - this.p0.x ) + 6 * mt * t * ( this.p2.x - this.p1.x ) + 3 * t2 * ( this.p3.x - this.p2.x ),
			y: 3 * mt2 * ( this.p1.y - this.p0.y ) + 6 * mt * t * ( this.p2.y - this.p1.y ) + 3 * t2 * ( this.p3.y - this.p2.y )
		};

	}

	/**
	 * Convert to SVG path command.
	 * @param {number} [precision=3] - Decimal precision
	 * @returns {string}
	 */
	toSVGCommand( precision = 3 ) {

		const round = ( v ) => v.toFixed( precision );
		return `C ${round( this.p1.x )},${round( this.p1.y )} ${round( this.p2.x )},${round( this.p2.y )} ${round( this.p3.x )},${round( this.p3.y )}`;

	}

}

/**
 * Fits Bezier splines to polylines.
 */
class SplineFitter {

	/**
	 * @param {Object} [options]
	 * @param {number} [options.tolerance=1.0] - Maximum allowed error
	 * @param {number} [options.maxIterations=4] - Max Newton-Raphson iterations
	 * @param {number} [options.cornerThreshold=0.5] - Cos angle threshold for corners
	 */
	constructor( options = {} ) {

		this.tolerance = options.tolerance ?? 1.0;
		this.maxIterations = options.maxIterations ?? 4;
		this.cornerThreshold = options.cornerThreshold ?? 0.5; // ~60 degrees

	}

	/**
	 * Fit Bezier curves to a polyline.
	 * @param {Array<{x: number, y: number}>} points
	 * @param {boolean} [isClosed=false] - Whether the path is closed
	 * @returns {BezierSegment[]}
	 */
	fitCurve( points, isClosed = false ) {

		if ( points.length < 2 ) return [];
		if ( points.length === 2 ) {

			return [ this.createLineSegment( points[ 0 ], points[ 1 ] ) ];

		}

		// Find corners (sharp angle changes)
		const corners = this.findCorners( points, isClosed );

		// Fit curves between corners
		const segments = [];

		for ( let i = 0; i < corners.length; i ++ ) {

			const startIdx = corners[ i ];
			const endIdx = corners[ ( i + 1 ) % corners.length ];

			// Get points for this segment
			let segmentPoints;

			if ( endIdx > startIdx ) {

				segmentPoints = points.slice( startIdx, endIdx + 1 );

			} else if ( isClosed ) {

				// Wrap around for closed paths
				segmentPoints = [ ...points.slice( startIdx ), ...points.slice( 0, endIdx + 1 ) ];

			} else {

				continue;

			}

			if ( segmentPoints.length < 2 ) continue;

			// Estimate tangents at endpoints
			const t1 = this.estimateTangent( segmentPoints, 0, true );
			const t2 = this.estimateTangent( segmentPoints, segmentPoints.length - 1, false );

			// Fit curves to this segment
			const fitted = this.fitBezier( segmentPoints, t1, t2 );
			segments.push( ...fitted );

		}

		return segments;

	}

	/**
	 * Find corner points where the path should be split.
	 * @param {Array<{x: number, y: number}>} points
	 * @param {boolean} isClosed
	 * @returns {number[]} Indices of corner points
	 */
	findCorners( points, isClosed ) {

		const corners = [ 0 ]; // Always start at index 0

		for ( let i = 1; i < points.length - 1; i ++ ) {

			const prev = points[ i - 1 ];
			const curr = points[ i ];
			const next = points[ i + 1 ];

			// Compute vectors
			const v1 = { x: curr.x - prev.x, y: curr.y - prev.y };
			const v2 = { x: next.x - curr.x, y: next.y - curr.y };

			// Normalize
			const len1 = Math.sqrt( v1.x * v1.x + v1.y * v1.y );
			const len2 = Math.sqrt( v2.x * v2.x + v2.y * v2.y );

			if ( len1 < 1e-10 || len2 < 1e-10 ) continue;

			v1.x /= len1; v1.y /= len1;
			v2.x /= len2; v2.y /= len2;

			// Dot product = cos(angle)
			const dot = v1.x * v2.x + v1.y * v2.y;

			if ( dot < this.cornerThreshold ) {

				corners.push( i );

			}

		}

		// For open paths, always end at last point
		if ( ! isClosed ) {

			corners.push( points.length - 1 );

		}

		return corners;

	}

	/**
	 * Estimate tangent at a point.
	 * @param {Array<{x: number, y: number}>} points
	 * @param {number} index
	 * @param {boolean} isStart - True for start point, false for end point
	 * @returns {{x: number, y: number}}
	 */
	estimateTangent( points, index, isStart ) {

		let dx, dy;

		if ( isStart ) {

			// Use first two points for start tangent
			const p0 = points[ 0 ];
			const p1 = points[ Math.min( 1, points.length - 1 ) ];
			dx = p1.x - p0.x;
			dy = p1.y - p0.y;

		} else {

			// Use last two points for end tangent
			const p0 = points[ Math.max( 0, points.length - 2 ) ];
			const p1 = points[ points.length - 1 ];
			dx = p1.x - p0.x;
			dy = p1.y - p0.y;

		}

		const len = Math.sqrt( dx * dx + dy * dy );

		if ( len < 1e-10 ) return { x: 1, y: 0 };

		return { x: dx / len, y: dy / len };

	}

	/**
	 * Fit Bezier curves to points with given end tangents.
	 * @param {Array<{x: number, y: number}>} points
	 * @param {{x: number, y: number}} t1 - Start tangent (unit vector)
	 * @param {{x: number, y: number}} t2 - End tangent (unit vector)
	 * @returns {BezierSegment[]}
	 */
	fitBezier( points, t1, t2 ) {

		if ( points.length === 2 ) {

			return [ this.createLineSegment( points[ 0 ], points[ 1 ] ) ];

		}

		// Compute chord-length parameterization
		const params = this.computeParameters( points );

		// Fit initial curve
		let bezier = this.generateBezier( points, params, t1, t2 );

		// Check error and refine
		const { maxError, splitIndex } = this.computeMaxError( points, params, bezier );

		if ( maxError <= this.tolerance ) {

			return [ bezier ];

		}

		// If error is still too large after iterations, split and recurse
		if ( maxError > this.tolerance ) {

			// Refine parameters using Newton-Raphson
			let refinedParams = params;

			for ( let iter = 0; iter < this.maxIterations; iter ++ ) {

				refinedParams = this.reparameterize( points, refinedParams, bezier );
				bezier = this.generateBezier( points, refinedParams, t1, t2 );

				const { maxError: newError } = this.computeMaxError( points, refinedParams, bezier );

				if ( newError <= this.tolerance ) {

					return [ bezier ];

				}

			}

			// Still too much error, split at max error point
			const left = points.slice( 0, splitIndex + 1 );
			const right = points.slice( splitIndex );

			// Estimate tangent at split point
			const tMid = this.estimateTangentAt( points, splitIndex );

			return [
				...this.fitBezier( left, t1, tMid ),
				...this.fitBezier( right, tMid, t2 )
			];

		}

		return [ bezier ];

	}

	/**
	 * Compute chord-length parameterization.
	 * @param {Array<{x: number, y: number}>} points
	 * @returns {number[]}
	 */
	computeParameters( points ) {

		const params = [ 0 ];
		let totalLength = 0;

		for ( let i = 1; i < points.length; i ++ ) {

			const dx = points[ i ].x - points[ i - 1 ].x;
			const dy = points[ i ].y - points[ i - 1 ].y;
			totalLength += Math.sqrt( dx * dx + dy * dy );
			params.push( totalLength );

		}

		// Normalize to [0, 1]
		if ( totalLength > 1e-10 ) {

			for ( let i = 1; i < params.length; i ++ ) {

				params[ i ] /= totalLength;

			}

		}

		return params;

	}

	/**
	 * Generate a Bezier curve using least squares fitting.
	 * @param {Array<{x: number, y: number}>} points
	 * @param {number[]} params
	 * @param {{x: number, y: number}} t1
	 * @param {{x: number, y: number}} t2
	 * @returns {BezierSegment}
	 */
	generateBezier( points, params, t1, t2 ) {

		const n = points.length - 1;
		const p0 = points[ 0 ];
		const p3 = points[ n ];

		// Compute A matrix coefficients
		let a00 = 0, a01 = 0, a10 = 0, a11 = 0;
		let c0x = 0, c0y = 0, c1x = 0, c1y = 0;

		for ( let i = 0; i <= n; i ++ ) {

			const t = params[ i ];
			const t2 = t * t;
			const t3 = t2 * t;
			const mt = 1 - t;
			const mt2 = mt * mt;
			const mt3 = mt2 * mt;

			// Bezier basis functions
			const b0 = mt3;
			const b1 = 3 * mt2 * t;
			const b2 = 3 * mt * t2;
			const b3 = t3;

			// A coefficients (derivatives of Bezier w.r.t. control point distances)
			const a0 = b1;
			const a1 = b2;

			a00 += a0 * a0;
			a01 += a0 * a1;
			a11 += a1 * a1;

			// Target point minus endpoints contribution
			const px = points[ i ].x - ( b0 * p0.x + b3 * p3.x );
			const py = points[ i ].y - ( b0 * p0.y + b3 * p3.y );

			c0x += a0 * px;
			c0y += a0 * py;
			c1x += a1 * px;
			c1y += a1 * py;

		}

		a10 = a01; // Symmetric matrix

		// Solve 2x2 linear system for alpha values
		const det = a00 * a11 - a01 * a10;

		let alpha1, alpha2;

		if ( Math.abs( det ) < 1e-10 ) {

			// Use heuristic: 1/3 of chord length
			const dist = Math.sqrt(
				( p3.x - p0.x ) ** 2 + ( p3.y - p0.y ) ** 2
			);
			alpha1 = alpha2 = dist / 3;

		} else {

			// Cramer's rule
			const detC0X = c0x * a11 - c1x * a01;
			const detC0Y = c0y * a11 - c1y * a01;
			const detXC1 = a00 * c1x - a10 * c0x;
			const detYC1 = a00 * c1y - a10 * c0y;

			// Average X and Y solutions
			alpha1 = ( detC0X + detC0Y ) / ( 2 * det );
			alpha2 = ( detXC1 + detYC1 ) / ( 2 * det );

		}

		// Ensure positive alphas
		alpha1 = Math.max( 0.001, alpha1 );
		alpha2 = Math.max( 0.001, alpha2 );

		// Compute control points
		const p1 = {
			x: p0.x + alpha1 * t1.x,
			y: p0.y + alpha1 * t1.y
		};

		const p2 = {
			x: p3.x - alpha2 * t2.x,
			y: p3.y - alpha2 * t2.y
		};

		return new BezierSegment( p0, p1, p2, p3 );

	}

	/**
	 * Compute maximum error between curve and points.
	 * @param {Array<{x: number, y: number}>} points
	 * @param {number[]} params
	 * @param {BezierSegment} bezier
	 * @returns {{maxError: number, splitIndex: number}}
	 */
	computeMaxError( points, params, bezier ) {

		let maxError = 0;
		let splitIndex = Math.floor( points.length / 2 );

		for ( let i = 1; i < points.length - 1; i ++ ) {

			const p = bezier.evaluate( params[ i ] );
			const dx = p.x - points[ i ].x;
			const dy = p.y - points[ i ].y;
			const error = dx * dx + dy * dy;

			if ( error > maxError ) {

				maxError = error;
				splitIndex = i;

			}

		}

		return {
			maxError: Math.sqrt( maxError ),
			splitIndex: splitIndex
		};

	}

	/**
	 * Reparameterize points using Newton-Raphson.
	 * @param {Array<{x: number, y: number}>} points
	 * @param {number[]} params
	 * @param {BezierSegment} bezier
	 * @returns {number[]}
	 */
	reparameterize( points, params, bezier ) {

		const newParams = [ 0 ];

		for ( let i = 1; i < points.length - 1; i ++ ) {

			const t = this.newtonRaphsonRoot( bezier, points[ i ], params[ i ] );
			newParams.push( Math.max( 0, Math.min( 1, t ) ) );

		}

		newParams.push( 1 );

		return newParams;

	}

	/**
	 * Find nearest parameter using Newton-Raphson.
	 * @param {BezierSegment} bezier
	 * @param {{x: number, y: number}} point
	 * @param {number} t - Initial parameter estimate
	 * @returns {number}
	 */
	newtonRaphsonRoot( bezier, point, t ) {

		// Q(t) - P
		const q = bezier.evaluate( t );
		const qp = { x: q.x - point.x, y: q.y - point.y };

		// Q'(t)
		const q1 = bezier.tangent( t );

		// Q''(t) - second derivative
		const t2 = t * t;
		const mt = 1 - t;

		const q2 = {
			x: 6 * mt * ( bezier.p2.x - 2 * bezier.p1.x + bezier.p0.x ) +
			   6 * t * ( bezier.p3.x - 2 * bezier.p2.x + bezier.p1.x ),
			y: 6 * mt * ( bezier.p2.y - 2 * bezier.p1.y + bezier.p0.y ) +
			   6 * t * ( bezier.p3.y - 2 * bezier.p2.y + bezier.p1.y )
		};

		// f(t) = (Q(t) - P) · Q'(t)
		const numerator = qp.x * q1.x + qp.y * q1.y;

		// f'(t) = Q'(t) · Q'(t) + (Q(t) - P) · Q''(t)
		const denominator = ( q1.x * q1.x + q1.y * q1.y ) + ( qp.x * q2.x + qp.y * q2.y );

		if ( Math.abs( denominator ) < 1e-10 ) return t;

		return t - numerator / denominator;

	}

	/**
	 * Estimate tangent at an interior point.
	 * @param {Array<{x: number, y: number}>} points
	 * @param {number} index
	 * @returns {{x: number, y: number}}
	 */
	estimateTangentAt( points, index ) {

		const prev = points[ Math.max( 0, index - 1 ) ];
		const next = points[ Math.min( points.length - 1, index + 1 ) ];

		const dx = next.x - prev.x;
		const dy = next.y - prev.y;
		const len = Math.sqrt( dx * dx + dy * dy );

		if ( len < 1e-10 ) return { x: 1, y: 0 };

		return { x: dx / len, y: dy / len };

	}

	/**
	 * Create a line segment as a degenerate Bezier.
	 * @param {{x: number, y: number}} p0
	 * @param {{x: number, y: number}} p1
	 * @returns {BezierSegment}
	 */
	createLineSegment( p0, p1 ) {

		// Control points at 1/3 and 2/3 along the line
		const p1Ctrl = {
			x: p0.x + ( p1.x - p0.x ) / 3,
			y: p0.y + ( p1.y - p0.y ) / 3
		};
		const p2Ctrl = {
			x: p0.x + 2 * ( p1.x - p0.x ) / 3,
			y: p0.y + 2 * ( p1.y - p0.y ) / 3
		};

		return new BezierSegment( p0, p1Ctrl, p2Ctrl, p1 );

	}

	/**
	 * Convert Bezier segments to SVG path string.
	 * @param {BezierSegment[]} segments
	 * @param {number} [precision=3]
	 * @returns {string}
	 */
	toSVGPath( segments, precision = 3 ) {

		if ( segments.length === 0 ) return '';

		const round = ( v ) => v.toFixed( precision );

		let path = `M ${round( segments[ 0 ].p0.x )},${round( segments[ 0 ].p0.y )}`;

		for ( const segment of segments ) {

			path += ' ' + segment.toSVGCommand( precision );

		}

		return path;

	}

	/**
	 * Convert a closed path to SVG.
	 * @param {BezierSegment[]} segments
	 * @param {number} [precision=3]
	 * @returns {string}
	 */
	toClosedSVGPath( segments, precision = 3 ) {

		const path = this.toSVGPath( segments, precision );
		return path + ' Z';

	}

}

export { SplineFitter, BezierSegment };
