import { useCallback, useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { geoGraticule10, geoOrthographic, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import landTopology from 'world-atlas/land-110m.json';
import BrandMark from './BrandMark';
import './pulse-globe.css';

// Natural Earth land outlines via world-atlas (ISC; Natural Earth data is public domain).
const topology = landTopology as unknown as Topology<{ land: GeometryCollection }>;
const land = feature(topology, topology.objects.land);
const graticule = geoGraticule10();
const STEP = 0.38;

/** A decorative globe, not a map of market data. Drag, touch or use arrow keys. */
export default function PulseOrbit() {
  const globeRef = useRef<HTMLDivElement>(null);
  const landRef = useRef<SVGPathElement>(null);
  const gridRef = useRef<SVGPathElement>(null);
  const rotation = useRef<[number, number]>([-20, -15]);
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);

  const renderGlobe = useCallback(() => {
    const projection = geoOrthographic().translate([200, 200]).scale(171)
      .rotate([rotation.current[0], rotation.current[1], 0]).clipAngle(90).precision(0.6);
    const path = geoPath(projection);
    landRef.current?.setAttribute('d', path(land) ?? '');
    gridRef.current?.setAttribute('d', path(graticule) ?? '');
  }, []);

  useEffect(() => {
    renderGlobe();
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    let visible = true;
    let frame = 0;
    let previous = 0;
    const animate = (now: number) => {
      if (!previous) previous = now;
      if (now - previous >= 40) {
        if (!pointer.current) {
          rotation.current[0] = (rotation.current[0] + Math.min(now - previous, 100) * 0.003) % 360;
          renderGlobe();
        }
        previous = now;
      }
      frame = window.requestAnimationFrame(animate);
    };
    const updateAnimation = () => {
      if (visible && !media.matches && !frame) frame = window.requestAnimationFrame(animate);
      if ((!visible || media.matches) && frame) {
        window.cancelAnimationFrame(frame);
        frame = 0;
        previous = 0;
      }
    };
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      updateAnimation();
    });
    if (globeRef.current) observer?.observe(globeRef.current);
    media.addEventListener('change', updateAnimation);
    updateAnimation();
    return () => { window.cancelAnimationFrame(frame); observer?.disconnect(); media.removeEventListener('change', updateAnimation); };
  }, [renderGlobe]);

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const drag = pointer.current;
    if (!drag || drag.id !== event.pointerId) return;
    rotation.current = [rotation.current[0] + (event.clientX - drag.x) * STEP,
      Math.max(-85, Math.min(85, rotation.current[1] - (event.clientY - drag.y) * STEP))];
    drag.x = event.clientX;
    drag.y = event.clientY;
    renderGlobe();
  }
  function endPointer(event: PointerEvent<HTMLDivElement>) {
    if (pointer.current?.id === event.pointerId) pointer.current = null;
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const steps: Record<string, [number, number]> = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, 10], ArrowDown: [0, -10] };
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    rotation.current = [rotation.current[0] + step[0], Math.max(-85, Math.min(85, rotation.current[1] + step[1]))];
    renderGlobe();
  }

  return (
    <div className="pulse-globe">
      <div className="pulse-globe__halo" aria-hidden="true" />
      <div ref={globeRef} className="pulse-globe__control" tabIndex={0} role="application"
        aria-label="Декоративный земной шар Market Pulse. Вращайте мышью, пальцем или стрелками клавиатуры."
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endPointer}
        onPointerCancel={endPointer} onLostPointerCapture={endPointer} onKeyDown={onKeyDown}>
        <svg className="pulse-globe__map" viewBox="0 0 400 400" aria-hidden="true">
          <defs>
            <radialGradient id="globe-ocean" cx="35%" cy="25%" r="80%"><stop stopColor="#1c6381" /><stop offset="0.55" stopColor="#103b5c" /><stop offset="1" stopColor="#071b34" /></radialGradient>
            <radialGradient id="globe-shade" cx="35%" cy="24%" r="78%"><stop offset="0.4" stopColor="#00162c" stopOpacity="0" /><stop offset="1" stopColor="#001020" stopOpacity="0.75" /></radialGradient>
          </defs>
          <circle cx="200" cy="200" r="171" fill="url(#globe-ocean)" />
          <path ref={gridRef} className="pulse-globe__grid" />
          <path ref={landRef} className="pulse-globe__land" />
          <circle cx="200" cy="200" r="171" fill="url(#globe-shade)" />
          <circle cx="200" cy="200" r="171" className="pulse-globe__edge" />
        </svg>
        <div className="pulse-globe__emblem" aria-hidden="true">
          <span className="pulse-globe__ring" />
          <BrandMark className="pulse-globe__mark" />
        </div>
      </div>
      <p className="pulse-globe__hint">Вращайте шар мышью или пальцем</p>
    </div>
  );
}
