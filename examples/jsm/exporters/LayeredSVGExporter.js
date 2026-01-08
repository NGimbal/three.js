import { Color, Matrix4 } from 'three';

import { HalfEdgeMesh } from './layeredsvg/HalfEdgeMesh.js';
import { ViewMapBuilder, Region } from './layeredsvg/ViewMapBuilder.js';
import { AdjacencyOcclusionGraph } from './layeredsvg/AdjacencyOcclusionGraph.js';
import { CycleResolver } from './layeredsvg/CycleResolver.js';
import { GeodesicDistanceField } from './layeredsvg/GeodesicDistanceField.js';
import { MeshCutter } from './layeredsvg/MeshCutter.js';
import { BoundaryExtractor } from './layeredsvg/BoundaryExtractor.js';
import { SplineFitter } from './layeredsvg/SplineFitter.js';

/**
 * Exports three.js scenes to layered SVG format.
 *
 * Unlike the standard SVGRenderer which outputs a "triangle soup",
 * this exporter produces properly layered vector regions that can be
 * easily edited in tools like Illustrator or Inkscape.
 *
 * The algorithm:
 * 1. Converts mesh to half-edge structure
 * 2. Detects contours and builds constant visibility regions
 * 3. Constructs adjacency-occlusion graph
 * 4. Resolves visibility cycles by computing geodesic cuts
 * 5. Extracts boundaries and fits smooth Bezier splines
 * 6. Outputs layered SVG with proper depth ordering
 *
 * @three_import import { LayeredSVGExporter } from 'three/addons/exporters/LayeredSVGExporter.js';
 */
class LayeredSVGExporter {

	constructor() {

		/**
		 * Export options.
		 * @type {Object}
		 */
		this.options = {

			// SVG output settings
			precision: 3,
			width: 800,
			height: 600,

			// Path rendering
			splineTolerance: 1.0,
			simplifyTolerance: 0.5,

			// Contour settings
			includeContours: true,
			contourStroke: '#000000',
			contourStrokeWidth: 1,
			contourFill: 'none',

			// Fill settings
			fillOpacity: 1,
			useCompoundPaths: true,

			// Algorithm settings
			useCurvatureWeighting: true,
			curvatureWeight: 1.0,
			maxCycleResolutionIterations: 100,

			// Debug
			debug: false

		};

	}

	/**
	 * Export a scene to layered SVG.
	 *
	 * @param {Object3D} scene - The scene to export
	 * @param {Camera} camera - The camera defining the view
	 * @param {Object} [options] - Export options
	 * @returns {SVGElement} The generated SVG element
	 */
	export( scene, camera, options = {} ) {

		// Merge options
		const opts = { ...this.options, ...options };

		// Collect all meshes from scene
		const meshes = [];
		scene.traverseVisible( ( object ) => {

			if ( object.isMesh && object.geometry ) {

				meshes.push( object );

			}

		} );

		if ( meshes.length === 0 ) {

			console.warn( 'LayeredSVGExporter: No meshes found in scene' );
			return this.createEmptySVG( opts );

		}

		// Process each mesh
		const allLayers = new Map();
		const allContours = [];
		let layerOffset = 0;

		for ( const mesh of meshes ) {

			const result = this.processMesh( mesh, camera, opts );

			if ( result ) {

				// Merge layers with offset
				for ( const [ layerId, layerData ] of result.layers ) {

					allLayers.set( layerId + layerOffset, layerData );

				}

				allContours.push( ...result.contours );
				layerOffset += result.layers.size;

			}

		}

		// Generate SVG
		return this.generateSVG( allLayers, allContours, camera, opts );

	}

	/**
	 * Process a single mesh.
	 * @param {Mesh} mesh
	 * @param {Camera} camera
	 * @param {Object} opts
	 * @returns {{layers: Map, contours: Array}|null}
	 */
	processMesh( mesh, camera, opts ) {

		// Build half-edge mesh
		const heMesh = new HalfEdgeMesh();
		heMesh.fromBufferGeometry( mesh.geometry, mesh.matrixWorld, mesh.material );

		if ( opts.debug ) {

			console.log( 'HalfEdgeMesh stats:', heMesh.getStats() );

		}

		// Build view map (contours and regions)
		const viewMap = new ViewMapBuilder( heMesh, camera );
		viewMap.enableContourCuts = false; // Start without complex cuts
		const regions = viewMap.build();

		if ( opts.debug ) {

			console.log( 'Regions:', regions.size );

		}

		if ( regions.size === 0 ) {

			return null;

		}

		// Build adjacency-occlusion graph
		const graph = new AdjacencyOcclusionGraph( regions, camera, heMesh );

		if ( opts.debug ) {

			console.log( 'Graph stats:', graph.getStats() );

		}

		// Resolve cycles
		const cutter = new MeshCutter( heMesh );
		let iterations = 0;

		while ( iterations < opts.maxCycleResolutionIterations ) {

			iterations ++;

			const resolver = new CycleResolver( graph );

			if ( ! resolver.hasCycles() ) {

				break;

			}

			// Get largest conflicting SCC
			const scc = resolver.getLargestConflictingSCC();

			if ( ! scc ) break;

			// Select regions to cut
			const { occluders, occludees } = resolver.selectRegionsToCut( scc );

			if ( occluders.size === 0 || occludees.size === 0 ) break;

			// Compute geodesic distance field
			const distanceField = new GeodesicDistanceField( heMesh, {
				useCurvatureWeighting: opts.useCurvatureWeighting,
				curvatureWeight: opts.curvatureWeight
			} );

			distanceField.computeDistanceField( occluders, occludees, regions );

			// Cut the mesh
			const cutCount = cutter.cutAlongDistanceField( distanceField );

			if ( cutCount === 0 ) break;

			// Rebuild regions
			heMesh.buildRegions();

			// Update regions map
			regions.clear();
			for ( const face of heMesh.faces ) {

				if ( face.regionId < 0 ) continue;

				if ( ! regions.has( face.regionId ) ) {

					regions.set( face.regionId, new Region( face.regionId ) );

				}

				regions.get( face.regionId ).faces.add( face );

			}

			// Recompute region properties
			for ( const region of regions.values() ) {

				region.computeCentroid();
				region.computeBoundary();
				region.computeMaterial();

			}

			// Update graph
			graph.buildFromRegions( regions );

		}

		if ( opts.debug ) {

			console.log( 'Cycle resolution iterations:', iterations );

		}

		// Assign layers
		cutter.assignLayers( graph, regions );

		// Extract boundaries
		const boundaryExtractor = new BoundaryExtractor( heMesh );
		boundaryExtractor.extractAll();

		if ( opts.simplifyTolerance > 0 ) {

			boundaryExtractor.simplifyAll( opts.simplifyTolerance );

		}

		// Organize data by layer
		const layers = new Map();

		for ( const [ layerId, boundaries ] of boundaryExtractor.layerBoundaries ) {

			// Get layer color from region material
			let color = new Color( 0xcccccc );
			let material = null;

			for ( const [ regionId, region ] of regions ) {

				if ( region.layerId === layerId && region.material ) {

					material = region.material;

					if ( material.color ) {

						color = material.color.clone();

					}

					break;

				}

			}

			layers.set( layerId, {
				boundaries: boundaries,
				color: color,
				material: material
			} );

		}

		return {
			layers: layers,
			contours: boundaryExtractor.contourPaths
		};

	}

	/**
	 * Generate the final SVG element.
	 * @param {Map} layers
	 * @param {Array} contours
	 * @param {Camera} camera
	 * @param {Object} opts
	 * @returns {SVGElement}
	 */
	generateSVG( layers, contours, camera, opts ) {

		// Create SVG element
		const svg = document.createElementNS( 'http://www.w3.org/2000/svg', 'svg' );
		svg.setAttribute( 'xmlns', 'http://www.w3.org/2000/svg' );
		svg.setAttribute( 'width', opts.width );
		svg.setAttribute( 'height', opts.height );

		// Set viewBox based on camera
		const aspect = opts.width / opts.height;
		let viewBox;

		if ( camera.isOrthographicCamera ) {

			const halfWidth = ( camera.right - camera.left ) / 2;
			const halfHeight = ( camera.top - camera.bottom ) / 2;
			viewBox = `${- halfWidth} ${- halfHeight} ${halfWidth * 2} ${halfHeight * 2}`;

		} else {

			// Perspective: use normalized device coordinates
			viewBox = '-1 -1 2 2';

		}

		svg.setAttribute( 'viewBox', viewBox );

		// Add style for coordinate system (flip Y for SVG)
		const style = document.createElementNS( 'http://www.w3.org/2000/svg', 'style' );
		style.textContent = 'svg { transform: scaleY(-1); }';
		svg.appendChild( style );

		// Create spline fitter
		const fitter = new SplineFitter( {
			tolerance: opts.splineTolerance
		} );

		// Sort layers by ID (back to front)
		const sortedLayerIds = [ ...layers.keys() ].sort( ( a, b ) => a - b );

		// Render each layer
		for ( const layerId of sortedLayerIds ) {

			const layerData = layers.get( layerId );
			const group = this.createLayerGroup( layerId, layerData, fitter, opts );
			svg.appendChild( group );

		}

		// Render contours on top
		if ( opts.includeContours && contours.length > 0 ) {

			const contourGroup = this.createContourGroup( contours, fitter, opts );
			svg.appendChild( contourGroup );

		}

		return svg;

	}

	/**
	 * Create SVG group for a layer.
	 * @param {number} layerId
	 * @param {Object} layerData
	 * @param {SplineFitter} fitter
	 * @param {Object} opts
	 * @returns {SVGGElement}
	 */
	createLayerGroup( layerId, layerData, fitter, opts ) {

		const group = document.createElementNS( 'http://www.w3.org/2000/svg', 'g' );
		group.setAttribute( 'id', `layer-${layerId}` );
		group.setAttribute( 'data-layer', layerId );

		const colorStyle = layerData.color.getStyle();

		if ( opts.useCompoundPaths && layerData.boundaries.length > 1 ) {

			// Single compound path for all boundaries
			const pathData = layerData.boundaries.map( boundary => {

				const segments = fitter.fitCurve( boundary.points, boundary.isClosed );
				const pathStr = boundary.isClosed
					? fitter.toClosedSVGPath( segments, opts.precision )
					: fitter.toSVGPath( segments, opts.precision );
				return pathStr;

			} ).join( ' ' );

			const path = document.createElementNS( 'http://www.w3.org/2000/svg', 'path' );
			path.setAttribute( 'd', pathData );
			path.setAttribute( 'fill', colorStyle );
			path.setAttribute( 'fill-opacity', opts.fillOpacity );
			path.setAttribute( 'fill-rule', 'evenodd' );
			path.setAttribute( 'stroke', 'none' );
			group.appendChild( path );

		} else {

			// Separate path for each boundary
			for ( const boundary of layerData.boundaries ) {

				const segments = fitter.fitCurve( boundary.points, boundary.isClosed );
				const pathStr = boundary.isClosed
					? fitter.toClosedSVGPath( segments, opts.precision )
					: fitter.toSVGPath( segments, opts.precision );

				const path = document.createElementNS( 'http://www.w3.org/2000/svg', 'path' );
				path.setAttribute( 'd', pathStr );
				path.setAttribute( 'fill', colorStyle );
				path.setAttribute( 'fill-opacity', opts.fillOpacity );
				path.setAttribute( 'stroke', 'none' );
				group.appendChild( path );

			}

		}

		return group;

	}

	/**
	 * Create SVG group for contours.
	 * @param {Array} contours
	 * @param {SplineFitter} fitter
	 * @param {Object} opts
	 * @returns {SVGGElement}
	 */
	createContourGroup( contours, fitter, opts ) {

		const group = document.createElementNS( 'http://www.w3.org/2000/svg', 'g' );
		group.setAttribute( 'id', 'contours' );
		group.setAttribute( 'fill', opts.contourFill );
		group.setAttribute( 'stroke', opts.contourStroke );
		group.setAttribute( 'stroke-width', opts.contourStrokeWidth );
		group.setAttribute( 'stroke-linecap', 'round' );
		group.setAttribute( 'stroke-linejoin', 'round' );

		for ( const contour of contours ) {

			const segments = fitter.fitCurve( contour.points, contour.isClosed );
			const pathStr = contour.isClosed
				? fitter.toClosedSVGPath( segments, opts.precision )
				: fitter.toSVGPath( segments, opts.precision );

			const path = document.createElementNS( 'http://www.w3.org/2000/svg', 'path' );
			path.setAttribute( 'd', pathStr );
			group.appendChild( path );

		}

		return group;

	}

	/**
	 * Create an empty SVG element.
	 * @param {Object} opts
	 * @returns {SVGElement}
	 */
	createEmptySVG( opts ) {

		const svg = document.createElementNS( 'http://www.w3.org/2000/svg', 'svg' );
		svg.setAttribute( 'xmlns', 'http://www.w3.org/2000/svg' );
		svg.setAttribute( 'width', opts.width );
		svg.setAttribute( 'height', opts.height );
		svg.setAttribute( 'viewBox', `0 0 ${opts.width} ${opts.height}` );
		return svg;

	}

	/**
	 * Export to SVG string.
	 * @param {Object3D} scene
	 * @param {Camera} camera
	 * @param {Object} [options]
	 * @returns {string}
	 */
	exportToString( scene, camera, options = {} ) {

		const svg = this.export( scene, camera, options );
		const serializer = new XMLSerializer();
		return serializer.serializeToString( svg );

	}

	/**
	 * Export and download as SVG file.
	 * @param {Object3D} scene
	 * @param {Camera} camera
	 * @param {string} [filename='export.svg']
	 * @param {Object} [options]
	 */
	exportToFile( scene, camera, filename = 'export.svg', options = {} ) {

		const svgString = this.exportToString( scene, camera, options );
		const blob = new Blob( [ svgString ], { type: 'image/svg+xml' } );
		const url = URL.createObjectURL( blob );

		const link = document.createElement( 'a' );
		link.href = url;
		link.download = filename;
		link.click();

		URL.revokeObjectURL( url );

	}

}

export { LayeredSVGExporter };
