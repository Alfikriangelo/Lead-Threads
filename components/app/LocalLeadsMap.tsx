"use client";

import type {
  CircleMarker as LeafletCircleMarker,
  Map as LeafletMap,
} from "leaflet";
import { useEffect, useRef, useState } from "react";
import "leaflet/dist/leaflet.css";
import type {
  LocalBusinessLeadRecord,
  LocalLeadViewport,
} from "@/lib/domain";

const INDONESIA_CENTER: [number, number] = [-2.5, 118];

const STATUS_COLORS: Record<
  LocalBusinessLeadRecord["websiteStatus"],
  string
> = {
  NO_WEBSITE: "#4a3bd0",
  SOCIAL_ONLY: "#8a5209",
  HAS_WEBSITE: "#5d6379",
};

type LocalLeadsMapProps = {
  leads: LocalBusinessLeadRecord[];
  selectedId: string | null;
  focusKey: number;
  onSelect: (leadId: string) => void;
  onAreaChange: (bounds: LocalLeadViewport) => void;
};

export default function LocalLeadsMap({
  leads,
  selectedId,
  focusKey,
  onSelect,
  onAreaChange,
}: LocalLeadsMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const leafletRef = useRef<typeof import("leaflet") | null>(null);
  const markersRef = useRef<Map<string, LeafletCircleMarker>>(new Map());
  const onSelectRef = useRef(onSelect);
  const onAreaChangeRef = useRef(onAreaChange);
  const selectedIdRef = useRef(selectedId);
  const leadsRef = useRef(leads);
  const suppressMoveRef = useRef(false);
  const [mapVersion, setMapVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    onAreaChangeRef.current = onAreaChange;
  }, [onAreaChange]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    leadsRef.current = leads;
  }, [leads]);

  useEffect(() => {
    let cancelled = false;
    let createdMap: LeafletMap | null = null;
    const markers = markersRef.current;

    async function init() {
      try {
        const L = (await import("leaflet")).default;
        if (cancelled || !containerRef.current) return;

        const map = L.map(containerRef.current, {
          center: INDONESIA_CENTER,
          zoom: 5,
          scrollWheelZoom: false,
        });
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution:
            '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        }).addTo(map);

        map.on("moveend", () => {
          if (suppressMoveRef.current) return;
          const bounds = map.getBounds();
          const north = Math.max(-90, Math.min(90, bounds.getNorth()));
          const south = Math.max(-90, Math.min(90, bounds.getSouth()));
          const east = Math.max(-180, Math.min(180, bounds.getEast()));
          const west = Math.max(-180, Math.min(180, bounds.getWest()));
          if (north <= south || east <= west) return;
          onAreaChangeRef.current({ north, south, east, west });
        });

        createdMap = map;
        mapRef.current = map;
        leafletRef.current = L;
        setMapVersion((value) => value + 1);
      } catch {
        if (!cancelled) {
          setError(
            "The map could not load. Search results are still available in the table.",
          );
        }
      }
    }

    void init();
    return () => {
      cancelled = true;
      markers.clear();
      leafletRef.current = null;
      mapRef.current = null;
      if (createdMap) createdMap.remove();
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const L = leafletRef.current;
    if (!map || !L) return;

    for (const marker of markersRef.current.values()) marker.remove();
    markersRef.current.clear();

    const located = leads.filter(
      (lead): lead is LocalBusinessLeadRecord & {
        latitude: number;
        longitude: number;
      } => lead.latitude !== null && lead.longitude !== null,
    );

    for (const lead of located) {
      const selected = lead.id === selectedIdRef.current;
      const marker = L.circleMarker([lead.latitude, lead.longitude], {
        radius: selected ? 10 : 8,
        color: "#ffffff",
        weight: selected ? 3 : 2,
        fillColor: STATUS_COLORS[lead.websiteStatus],
        fillOpacity: 1,
      });
      const tooltip = document.createElement("div");
      tooltip.textContent = lead.name;
      marker.bindTooltip(tooltip, { direction: "top", offset: [0, -8] });
      marker.on("click", () => onSelectRef.current(lead.id));
      marker.addTo(map);
      markersRef.current.set(lead.id, marker);
    }
  }, [leads, mapVersion]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    for (const [id, marker] of markersRef.current) {
      const selected = id === selectedId;
      marker.setRadius(selected ? 10 : 8);
      marker.setStyle({ weight: selected ? 3 : 2 });
      if (!selected && marker.isTooltipOpen()) marker.closeTooltip();
    }

    if (!selectedId) return;
    const selectedLead = leadsRef.current.find(
      (lead) => lead.id === selectedId,
    );
    if (
      !selectedLead ||
      selectedLead.latitude === null ||
      selectedLead.longitude === null
    ) {
      return;
    }
    suppressMoveRef.current = true;
    try {
      map.setView(
        [selectedLead.latitude, selectedLead.longitude],
        Math.max(map.getZoom(), 15),
        { animate: false },
      );
    } finally {
      suppressMoveRef.current = false;
    }
    markersRef.current.get(selectedId)?.openTooltip();
  }, [focusKey, mapVersion, selectedId]);

  return (
    <div className="relative z-0 h-[300px] w-full overflow-hidden rounded-card border border-line bg-paper sm:h-[420px] lg:h-[480px] xl:h-[560px]">
      <div
        ref={containerRef}
        role="region"
        aria-label="Map of current local search results"
        className="h-full w-full"
      />
      {error ? (
        <div className="absolute inset-0 z-[1000] flex items-center justify-center bg-paper/95 px-6 text-center text-sm text-muted">
          {error}
        </div>
      ) : null}
    </div>
  );
}
