import React, { useState } from "react";
import { Plus, Search } from "lucide-react";
import { QuernStrings } from "../i18n/strings";
import { CollectionFolder } from "../model/state";
import { CollectionSourceOption, tmdbCollectionDiscoverOptions } from "../data/storage";

interface CollectionTmdbFolderAdderProps {
  strings: QuernStrings;
  onAddFolder: (folder: CollectionFolder) => void;
}

export const CollectionTmdbFolderAdder: React.FC<CollectionTmdbFolderAdderProps> = ({
  strings,
  onAddFolder,
}) => {
  const [mode, setMode] = useState<"closed" | "DISCOVER" | "LIST">("closed");
  const [discoverBy, setDiscoverBy] = useState<"GENRE" | "COMPANY" | "NETWORK" | "KEYWORD">("GENRE");
  const [mediaType, setMediaType] = useState<"MOVIE" | "SERIES">("MOVIE");
  const [sort, setSort] = useState<"POPULAR" | "NEWEST" | "TOP_RATED">("POPULAR");
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<CollectionSourceOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [listId, setListId] = useState("");
  const [listTitle, setListTitle] = useState("");

  const runSearch = async () => {
    setSearching(true);
    try {
      const res = await tmdbCollectionDiscoverOptions(discoverBy, mediaType, query);
      setOptions(res);
    } finally {
      setSearching(false);
    }
  };

  if (mode === "closed") {
    return (
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button
          type="button"
          className="q-btn"
          style={{ fontSize: 12, padding: "5px 10px" }}
          onClick={() => {
            setMode("DISCOVER");
            setOptions([]);
            void tmdbCollectionDiscoverOptions("GENRE", "MOVIE", "").then(setOptions);
          }}
        >
          <Plus size={13} />
          <span>{strings.collectionAddTmdbDiscover}</span>
        </button>
        <button
          type="button"
          className="q-btn"
          style={{ fontSize: 12, padding: "5px 10px" }}
          onClick={() => setMode("LIST")}
        >
          <Plus size={13} />
          <span>{strings.collectionAddTmdbList}</span>
        </button>
      </div>
    );
  }

  if (mode === "LIST") {
    return (
      <div
        style={{
          display: "flex",
          gap: 8,
          flexWrap: "wrap",
          alignItems: "center",
          padding: 10,
          borderRadius: 12,
          background: "rgba(0,0,0,0.25)",
          border: "1px solid var(--q-border)",
        }}
      >
        <input
          className="q-input"
          style={{ width: 150 }}
          value={listId}
          onChange={(e) => setListId(e.target.value.replace(/[^0-9]/g, ""))}
          placeholder={strings.collectionListIdPlaceholder}
          dir="ltr"
        />
        <input
          className="q-input"
          style={{ flex: 1, minWidth: 160 }}
          value={listTitle}
          onChange={(e) => setListTitle(e.target.value)}
          placeholder={strings.newCollectionPlaceholder}
        />
        <button
          type="button"
          className="q-btn primary"
          style={{ padding: "6px 12px", fontSize: 12 }}
          disabled={!listId || !listTitle.trim()}
          onClick={() => {
            onAddFolder({
              id: `f_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
              title: listTitle.trim(),
              source: "LIST",
              sourceId: listId,
              mediaType: "MOVIE",
              sort: "POPULAR",
            });
            setListId("");
            setListTitle("");
            setMode("closed");
          }}
        >
          {strings.createBtn}
        </button>
        <button
          type="button"
          className="q-btn"
          style={{ padding: "6px 10px", fontSize: 12 }}
          onClick={() => setMode("closed")}
        >
          {strings.cancelBtn}
        </button>
      </div>
    );
  }

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 8,
        padding: 10,
        borderRadius: 12,
        background: "rgba(0,0,0,0.25)",
        border: "1px solid var(--q-border)",
      }}
    >
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <select
          className="q-input"
          style={{ width: 130 }}
          value={discoverBy}
          onChange={(e) => setDiscoverBy(e.target.value as "GENRE" | "COMPANY" | "NETWORK" | "KEYWORD")}
        >
          <option value="GENRE">Genre</option>
          <option value="COMPANY">Studio</option>
          <option value="NETWORK">Network</option>
          <option value="KEYWORD">Keyword</option>
        </select>
        <select
          className="q-input"
          style={{ width: 110 }}
          value={mediaType}
          onChange={(e) => setMediaType(e.target.value as "MOVIE" | "SERIES")}
        >
          <option value="MOVIE">Movies</option>
          <option value="SERIES">Series</option>
        </select>
        <select
          className="q-input"
          style={{ width: 125 }}
          value={sort}
          onChange={(e) => setSort(e.target.value as "POPULAR" | "NEWEST" | "TOP_RATED")}
        >
          <option value="POPULAR">Popular</option>
          <option value="NEWEST">Newest</option>
          <option value="TOP_RATED">Top Rated</option>
        </select>
        <input
          className="q-input"
          style={{ flex: 1, minWidth: 160 }}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void runSearch();
          }}
          placeholder={strings.collectionSearchPlaceholder}
        />
        <button
          type="button"
          className="q-btn primary"
          style={{ padding: "6px 10px", fontSize: 12 }}
          disabled={searching}
          onClick={() => void runSearch()}
        >
          <Search size={13} />
        </button>
        <button
          type="button"
          className="q-btn"
          style={{ padding: "6px 10px", fontSize: 12 }}
          onClick={() => setMode("closed")}
        >
          {strings.cancelBtn}
        </button>
      </div>

      {options.length > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", maxHeight: 150, overflowY: "auto" }}>
          {options.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className="q-pill"
              style={{ fontSize: 12 }}
              onClick={() => {
                onAddFolder({
                  id: `f_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                  title: opt.label,
                  source: "DISCOVER",
                  sourceId: opt.id,
                  discoverBy,
                  mediaType,
                  sort,
                  image: opt.image,
                });
                setMode("closed");
              }}
            >
              + {opt.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
