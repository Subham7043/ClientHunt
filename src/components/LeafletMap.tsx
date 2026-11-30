import React, { useEffect, useMemo, useRef } from 'react';
import L from 'leaflet';
import type { BusinessLead } from '../types/domain';

interface LeafletMapProps {
  leads: BusinessLead[];
  onSelectLead?: (lead: BusinessLead) => void;
  heightClass?: string;
}

export function LeafletMap({ leads, onSelectLead, heightClass = 'h-[420px]' }: LeafletMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const onSelectLeadRef = useRef(onSelectLead);

  useEffect(() => {
    onSelectLeadRef.current = onSelectLead;
  }, [onSelectLead]);

  const mappable = useMemo(
    () =>
      leads.filter(
        (l) =>
          typeof l.latitude === 'number' &&
          typeof l.longitude === 'number' &&
          Number.isFinite(l.latitude) &&
          Number.isFinite(l.longitude)
      ),
    [leads]
  );

  // Clean up dead map instance if container unmounts (e.g., when mappable drops to 0)
  useEffect(() => {
    if (mappable.length === 0) {
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        layerGroupRef.current = null;
      }
      return;
    }

    const containerEl = containerRef.current;
    if (!containerEl) return;

    if (!mapRef.current) {
      const initialCenter: [number, number] = [mappable[0].latitude!, mappable[0].longitude!];
      const map = L.map(containerEl, {
        center: initialCenter,
        zoom: 12,
        scrollWheelZoom: false,
      });

      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors',
        maxZoom: 19,
      }).addTo(map);

      layerGroupRef.current = L.layerGroup().addTo(map);
      mapRef.current = map;

      // Ensure Leaflet recalculates tile bounds after layout paint
      requestAnimationFrame(() => {
        map.invalidateSize();
      });
    }

    const map = mapRef.current;
    const layerGroup = layerGroupRef.current;
    if (!map || !layerGroup) return;

    layerGroup.clearLayers();
    const bounds = L.latLngBounds([]);

    mappable.forEach((lead) => {
      const latlng: [number, number] = [lead.latitude!, lead.longitude!];
      bounds.extend(latlng);

      const marker = L.circleMarker(latlng, {
        radius: 8,
        fillColor: lead.isDemo ? '#7C3AED' : '#2563EB',
        color: '#FFFFFF',
        weight: 2,
        opacity: 1,
        fillOpacity: 0.92,
      });

      const esc = (val: string) =>
        val
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');

      const safeName = esc(lead.businessName);
      const safeCat = esc(lead.category);
      const safeLoc = esc(lead.address || lead.location);
      const ratingLine =
        lead.rating != null
          ? `<div style="font-size:11px;color:#b45309;margin-top:3px">★ ${lead.rating.toFixed(1)} (${lead.reviewCount ?? 0} reviews)</div>`
          : '';

      const popupEl = document.createElement('div');
      popupEl.style.minWidth = '200px';
      popupEl.style.fontFamily = 'sans-serif';
      popupEl.innerHTML = `
        <div style="font-weight:700;font-size:13px;color:#0f172a;margin-bottom:2px">${safeName}</div>
        <div style="font-size:11px;color:#475569;margin-bottom:4px">${safeCat} · Score ${lead.opportunityScore}/100</div>
        <div style="font-size:11px;color:#64748b">${safeLoc}</div>
        ${ratingLine}
      `;

      if (onSelectLeadRef.current) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = 'View Details & Photos';
        btn.style.cssText =
          'margin-top:8px;padding:5px 10px;border-radius:6px;background:#2563eb;color:#ffffff;font-size:11px;font-weight:600;border:none;cursor:pointer;width:100%';
        btn.addEventListener('click', () => {
          onSelectLeadRef.current?.(lead);
        });
        popupEl.appendChild(btn);
      }

      marker.bindPopup(popupEl);
      marker.addTo(layerGroup);
    });

    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
    }
    setTimeout(() => {
      map.invalidateSize();
    }, 120);
  }, [mappable]);

  // Keep tiles crisp when container resizes
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      mapRef.current?.invalidateSize();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [mappable.length]);

  useEffect(() => {
    return () => {
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        layerGroupRef.current = null;
      }
    };
  }, []);

  if (mappable.length === 0) {
    return (
      <div className={`${heightClass} w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0F172A] flex flex-col items-center justify-center p-6 text-center`}>
        <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
          No businesses with verified coordinates in the current view
        </p>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md">
          ClientHunt AI never invents geographic coordinates. Run a discovery search with Google Maps Search or OpenStreetMap to plot real business pins.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div
        ref={containerRef}
        className={`${heightClass} w-full rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-100 dark:bg-[#0B1221]`}
      />
      <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
        Showing {mappable.length} of {leads.length} businesses with verified GPS coordinates. Click any pin for details and photos.
      </p>
    </div>
  );
}
