// finder is used as a way to have a constant page displaying vehicles which meet certain conditions
// as of creation time, this is useful for tracking holiday trains (as train numbers change), but i could add other stuff later

import { Link, useParams, useNavigate, useSearchParams } from "react-router-dom";
import { useEffect, useState, useMemo } from "react";
import { agencies } from "../../config";
import Meta from "../../components/meta";
import Oneko from "../../components/extras/oneko";
import { hoursMinutesUntilArrival } from "../../components/extras/randomTools";
import PieroSnowfall from "../../components/snowFallPiero";

const timeFormat = (time) => {
  const date = new Date(time);
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

// filters are stored in the url as `operation:key:value;operation:key:value;`
// keys can be dot paths into the train object (ie `extra.holidayChristmas`)
const isTrue = (value) => value === true || value === "true";
const FILTER_OPERATIONS = {
  includes: { label: "includes", needsValue: true, test: (value, target) => String(value ?? "").includes(target) },
  startsWith: { label: "starts with", needsValue: true, test: (value, target) => String(value ?? "").startsWith(target) },
  endsWith: { label: "ends with", needsValue: true, test: (value, target) => String(value ?? "").endsWith(target) },
  equals: { label: "equals", needsValue: true, test: (value, target) => String(value ?? "") === target },
  notEquals: { label: "does not equal", needsValue: true, test: (value, target) => String(value ?? "") !== target },
  isTrue: { label: "is true", needsValue: false, test: (value) => isTrue(value) },
  isNotTrue: { label: "is not true", needsValue: false, test: (value) => !isTrue(value) }
};

// suggestions for the key input, users can still type whatever they want
const COMMON_KEYS = ["runNumber", "line", "lineCode", "dest", "lineColor", "realTime", "extra.holidayChristmas", "extra.holidayGay"];

// allows js-ish input like `train?.extra?.holidayChristmas`
const normalizeKey = (key) =>
  key
    .trim()
    .replace(/\?/g, "")
    .replace(/^train\./, "")
    .replace(/[:;]/g, "");

const getValueAtPath = (obj, key) =>
  normalizeKey(key)
    .split(".")
    .filter((part) => part.length > 0)
    .reduce((current, part) => (current == null ? undefined : current[part]), obj);

const parseFilters = (filtersString) =>
  (filtersString ?? "")
    .split(";")
    .filter((filter) => filter.length > 0)
    .map((filter) => {
      const [op, key = "", ...rest] = filter.split(":");
      let value = rest.join(":");
      try {
        value = decodeURIComponent(value);
      } catch (e) {
        // older links may contain a raw %, just use the value as is
      }
      return { op, key, value };
    });

const serializeFilters = (filters) =>
  filters
    .filter((filter) => normalizeKey(filter.key).length > 0)
    .map((filter) => {
      const value = FILTER_OPERATIONS[filter.op]?.needsValue
        ? filter.value.replace(/%/g, "%25").replace(/;/g, "%3B")
        : "";
      return `${filter.op}:${normalizeKey(filter.key)}:${value};`;
    })
    .join("");

const trainMatchesFilters = (train, filters, filterType) => {
  if (filters.length == 0) return true;

  const filterResults = filters.map((filter) => {
    const operation = FILTER_OPERATIONS[filter.op];
    if (!operation) return false;
    try {
      return operation.test(getValueAtPath(train, filter.key), filter.value);
    } catch (e) {
      console.log("Error processing filter:", filter);
      console.log(e);
      return false;
    }
  });

  return filterType == "OR" ? filterResults.some((bool) => bool) : filterResults.every((bool) => bool);
};

const inputStyle = {
  fontSize: "1rem",
  padding: "4px 8px",
  color: "#fff",
  backgroundColor: "#444",
  border: "2px solid #555",
  minWidth: 0
};

const buttonStyle = {
  ...inputStyle,
  cursor: "pointer"
};

const Finder = () => {
  const { agency } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [allTrains, setAllTrains] = useState([]);
  const [lastFetched, setLastFetched] = useState(0);
  const [loadingMessage, setLoadingMessage] = useState("Loading trains...");
  const [isLoading, setIsLoading] = useState(true);
  const [activateSnowfall, setActivateSnowfall] = useState(false);

  const agencyMeta = agencies[agency];

  const finderConditions = {
    holidayChristmas: {
      title: `Holiday ${agencyMeta.typePlural}`,
      description: `All ${agencyMeta.typeCodePlural} that are marked to be holiday/christmas themed.`,
      filterType: "AND",
      filters: [{ op: "isTrue", key: "extra.holidayChristmas", value: "" }]
    }
  };

  let settings = JSON.parse(localStorage.getItem("transitstatus_v1_settings") ?? "{}");
  if (!settings.playgroundEnabled) settings.playgroundEnabled = false;

  // active filters come from the url, either a preset (`?preset=holidayChristmas`) or custom filters
  const searchParamsString = searchParams.toString();
  const presetParam = searchParams.get("preset");
  const activePreset = presetParam && finderConditions[presetParam] ? presetParam : "";
  const activeFilterType = activePreset
    ? finderConditions[activePreset].filterType
    : searchParams.get("filterType") == "OR"
      ? "OR"
      : "AND";
  const activeFilters = useMemo(
    () => (activePreset ? finderConditions[activePreset].filters : parseFilters(searchParams.get("filters"))),
    [searchParamsString, agency]
  );

  const filteredTrains = useMemo(
    () => allTrains.filter((train) => trainMatchesFilters(train, activeFilters, activeFilterType)),
    [allTrains, activeFilters, activeFilterType]
  );

  // editor state, only applied to the url once the user hits apply (or picks a preset)
  const [editorOpen, setEditorOpen] = useState(false);
  const [draftPreset, setDraftPreset] = useState(activePreset);
  const [draftFilterType, setDraftFilterType] = useState(activeFilterType);
  const [draftFilters, setDraftFilters] = useState(activeFilters);

  useEffect(() => {
    setDraftPreset(activePreset);
    setDraftFilterType(activeFilterType);
    setDraftFilters(activeFilters.map((filter) => ({ ...filter })));
  }, [searchParamsString, agency]);

  const writeFiltersToUrl = (params) => {
    const prev = searchParams.get("prev");
    if (prev) params.prev = prev;
    setSearchParams(params, { replace: true });
  };

  const applyPreset = (presetKey) => {
    if (presetKey) {
      writeFiltersToUrl({ preset: presetKey });
    } else {
      // switching to custom keeps whatever is in the editor so it can be tweaked
      setDraftPreset("");
    }
  };

  const applyDraftFilters = () => {
    if (draftPreset) {
      writeFiltersToUrl({ preset: draftPreset });
      return;
    }

    const filtersString = serializeFilters(draftFilters);
    writeFiltersToUrl(filtersString.length > 0 ? { filters: filtersString, filterType: draftFilterType } : {});
  };

  const updateDraftFilter = (index, changes) => {
    setDraftPreset("");
    setDraftFilters((filters) => filters.map((filter, i) => (i == index ? { ...filter, ...changes } : filter)));
  };

  const addDraftFilter = () => {
    setDraftPreset("");
    setDraftFilters((filters) => [...filters, { op: "includes", key: "runNumber", value: "" }]);
  };

  const removeDraftFilter = (index) => {
    setDraftPreset("");
    setDraftFilters((filters) => filters.filter((_, i) => i != index));
  };

  // shares the applied filters (not unapplied editor changes), without `prev` since that's only for back navigation
  const [shareMessage, setShareMessage] = useState("");

  useEffect(() => {
    if (!shareMessage) return;
    const timeout = setTimeout(() => setShareMessage(""), 2000);
    return () => clearTimeout(timeout);
  }, [shareMessage]);

  const shareFilters = async () => {
    const shareParams = new URLSearchParams(searchParams);
    shareParams.delete("prev");
    const shareParamsString = shareParams.toString();
    const shareURL = `${window.location.origin}${window.location.pathname}${
      shareParamsString.length > 0 ? `?${shareParamsString}` : ""
    }`;

    if (navigator.share) {
      try {
        await navigator.share({ title: document.title, url: shareURL });
        return;
      } catch (e) {
        if (e.name == "AbortError") return; // user closed the share sheet
      }
    }

    try {
      await navigator.clipboard.writeText(shareURL);
      setShareMessage("Link copied!");
    } catch (e) {
      window.prompt("Copy this link:", shareURL);
    }
  };

  const filterSummary = activePreset
    ? `Preset: ${finderConditions[activePreset].title}`
    : activeFilters.length == 0
      ? `No filters, showing all ${agencyMeta.typePlural.toLowerCase()}`
      : `${activeFilters.length} filter${activeFilters.length == 1 ? "" : "s"}, matching ${
          activeFilterType == "OR" ? "any" : "all"
        }`;

  useEffect(() => {
    const fetchData = () => {
      window.dataManager
        .getData(agency, "trains")
        .then((data) => {
          const prefiltered = Object.keys(data).map((runNumber) => {
            const train = data[runNumber];

            return {
              ...train,
              runNumber,
              nextStop: train.predictions.length > 1 ? train.predictions[0] : null,
              finalStop: train.predictions.length > 0 ? train.predictions.at(-1) : null
            };
          });

          setAllTrains(prefiltered);

          window.dataManager.getData(agency, "lastUpdated").then((ts) => {
            setLastFetched(new Date(ts).valueOf());
            setIsLoading(false);
          });
        })
        .catch((error) => {
          console.error(error);
          window.dataManager
            .getData(agency, "shitsFucked")
            .then((raw) => {
              if (raw != "Not found") {
                const shitsFucked = JSON.parse(raw);
                if (shitsFucked.shitIsFucked) {
                  setLoadingMessage(shitsFucked.message);
                } else {
                  setLoadingMessage("Error loading data. Please try again later.");
                }
              }
              setIsLoading(true);
            })
            .catch((e) => {
              setLoadingMessage("Error loading data. Please try again later.");
            });
        });
    };

    fetchData();
    const interval = setInterval(fetchData, 60000);
    return () => clearInterval(interval);
  }, [agency]);

  document.title = `${agencyMeta.name} ${agencyMeta.type} Finder | Transitstat.us`;

  const SingleETAFinder = ({ train, stop, gapTop = false }) => {
    return (
      <div className="etaCombo" style={{ marginTop: gapTop ? "4px" : "0px" }}>
        {stop && !stop.noETA ? (
          <>
            <h3>{stop.stationName}</h3>
            <span
              style={{
                filter:
                  train.extra?.holidayChristmas || train.extra?.holidayGay
                    ? "drop-shadow(0px 0px 1px #000000) drop-shadow(0px 0px 2px #000000) drop-shadow(0px 0px 2px #000000)"
                    : null
              }}
            >
              <p className="trainLink">{hoursMinutesUntilArrival(stop.actualETA)}</p>
              <p className="trainLink" style={{ fontSize: "0.8em", whiteSpace: "nowrap" }}>
                {timeFormat(stop.actualETA)}
              </p>
            </span>
          </>
        ) : (
          <>
            <h3>{train.dest}</h3>
            <span
              style={{
                filter:
                  train.extra?.holidayChristmas || train.extra?.holidayGay
                    ? "drop-shadow(0px 0px 1px #000000) drop-shadow(0px 0px 2px #000000) drop-shadow(0px 0px 2px #000000)"
                    : null
              }}
            >
              <h3 className="trainLink">No ETA</h3>
            </span>
          </>
        )}
      </div>
    );
  };

  return (
    <main>
      <Oneko />
      {activateSnowfall ? <PieroSnowfall /> : null}
      <h1>
        {agencyMeta.name} {agencyMeta.type} Tracker
      </h1>
      <Meta />
      <div
        style={{
          maxWidth: "384px",
          padding: "0px 8px 4px 8px",
          marginBottom: "4px",
          marginTop: "12px",
          backgroundColor: "#333"
        }}
      >
        <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ marginTop: "4px" }}>{agencyMeta.type} Finder</h2>
          <span style={{ display: "flex", gap: "4px", marginTop: "4px" }}>
            <button style={buttonStyle} onClick={shareFilters}>
              {shareMessage || "Share"}
            </button>
            <button style={buttonStyle} onClick={() => setEditorOpen((open) => !open)}>
              {editorOpen ? "Hide Filters" : "Edit Filters"}
            </button>
          </span>
        </span>
        <p>As of {new Date(lastFetched).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p>
        <p>
          {filterSummary}
          {isLoading ? "" : ` (${filteredTrains.length} found)`}
        </p>
        {editorOpen ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginTop: "8px", paddingBottom: "4px" }}>
            <label style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
              Preset
              <select style={buttonStyle} value={draftPreset} onChange={(e) => applyPreset(e.target.value)}>
                <option value="">Custom</option>
                {Object.keys(finderConditions).map((key) => (
                  <option value={key} key={key}>
                    {finderConditions[key].title}
                  </option>
                ))}
              </select>
            </label>
            {draftPreset ? <p style={{ fontSize: "0.9em" }}>{finderConditions[draftPreset].description}</p> : null}
            <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
              Match
              <select
                style={{ ...buttonStyle, flex: 1 }}
                value={draftFilterType}
                onChange={(e) => {
                  setDraftPreset("");
                  setDraftFilterType(e.target.value);
                }}
              >
                <option value="AND">all filters</option>
                <option value="OR">any filter</option>
              </select>
            </label>
            <datalist id="finderFilterKeys">
              {COMMON_KEYS.map((key) => (
                <option value={key} key={key} />
              ))}
            </datalist>
            {draftFilters.map((filter, index) => {
              const operation = FILTER_OPERATIONS[filter.op];
              return (
                <div key={index} style={{ display: "flex", gap: "4px" }}>
                  <input
                    type="text"
                    list="finderFilterKeys"
                    placeholder="key (ie runNumber)"
                    value={filter.key}
                    onChange={(e) => updateDraftFilter(index, { key: e.target.value })}
                    style={{ ...inputStyle, flex: 3 }}
                  />
                  <select
                    value={filter.op}
                    onChange={(e) => updateDraftFilter(index, { op: e.target.value })}
                    style={{ ...buttonStyle, flex: 2 }}
                  >
                    {operation ? null : <option value={filter.op}>{filter.op} (unknown)</option>}
                    {Object.keys(FILTER_OPERATIONS).map((op) => (
                      <option value={op} key={op}>
                        {FILTER_OPERATIONS[op].label}
                      </option>
                    ))}
                  </select>
                  {operation?.needsValue ? (
                    <input
                      type="text"
                      placeholder="value"
                      value={filter.value}
                      onChange={(e) => updateDraftFilter(index, { value: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key == "Enter") applyDraftFilters();
                      }}
                      style={{ ...inputStyle, flex: 2 }}
                    />
                  ) : null}
                  <button
                    style={buttonStyle}
                    onClick={() => removeDraftFilter(index)}
                    aria-label="Remove filter"
                    title="Remove filter"
                  >
                    ✕
                  </button>
                </div>
              );
            })}
            <div style={{ display: "flex", gap: "4px" }}>
              <button style={{ ...buttonStyle, flex: 1 }} onClick={addDraftFilter}>
                Add Filter
              </button>
              <button
                style={{ ...buttonStyle, flex: 1 }}
                onClick={() => {
                  setDraftPreset("");
                  setDraftFilters([]);
                }}
              >
                Clear
              </button>
              <button
                style={{ ...buttonStyle, flex: 1, backgroundColor: agencyMeta.color, color: agencyMeta.textColor }}
                onClick={applyDraftFilters}
              >
                Apply
              </button>
            </div>
          </div>
        ) : null}
      </div>
      <h3
        className="train"
        key="backButton"
        style={{
          backgroundColor: agencyMeta.color,
          color: agencyMeta.textColor,
          maxWidth: "384px",
          marginBottom: "4px"
        }}
        onClick={() => {
          //see if querey string has prev
          const prev = searchParams.get("prev");

          if (prev) {
            navigate(-1);
          } else if (history.state.idx && history.state.idx > 0) {
            navigate(-1);
          } else {
            navigate(`/${agency}`, { replace: true }); //fallback
          }
        }}
      >
        Go Back
      </h3>
      <div className="trains">
        {isLoading ? (
          <p style={{ maxWidth: "384px", padding: "8px", background: "#333" }}>{loadingMessage}</p>
        ) : (
          filteredTrains
            .sort((a, b) => {
              if (!a.finalStop) return 1;
              if (!b.finalStop) return -1;
              return a.finalStop.actualETA - b.finalStop.actualETA;
            })
            .map((train) => {
              if (train.extra?.holidayChristmas && !activateSnowfall) setActivateSnowfall(true);

              return (
                <Link to={`/${agency}/track/${train.runNumber}`} key={train.runNumber} className="trainLink">
                  <div
                    className="train"
                    style={{
                      background: train.extra?.holidayChristmas
                        ? "repeating-linear-gradient(135deg, #94000a, #94000a 10px, #077001 10px, #077001 20px)"
                        : train.extra?.holidayGay
                          ? "repeating-linear-gradient(135deg, #e22016 0px 10px, #f28917 10px 20px, #efe524 20px 30px, #78b801 30px 40px, #2c58a4 40px 50px, #6d2380 50px 60px, #000 60px 70px, #945516 70px 80px, #7bcce5 80px 90px, #f4aec8 90px 100px, #fff 100px 110px, #fdd817 110px 120px, #66338b 120px 130px)"
                          : `#${train.lineColor}`,
                      color:
                        train.extra?.holidayChristmas || train.extra?.holidayGay
                          ? "#ffffff"
                          : `#${train.lineTextColor}`,
                      opacity: train.realTime ? 1 : 0.7
                    }}
                  >
                    <span
                      style={{
                        width: "100%",
                        filter:
                          train.extra?.holidayChristmas || train.extra?.holidayGay
                            ? "drop-shadow(0px 0px 1px #000000) drop-shadow(0px 0px 2px #000000) drop-shadow(0px 0px 2px #000000)"
                            : null
                      }}
                    >
                      <p className="text-vertical-align">
                        {agencyMeta.useCodeForShortName ? train.lineCode : train.line}
                        {agencyMeta.addLine ? " Line " : " "}
                        {agencyMeta.addType ? `${agencyMeta.type} ` : ""}
                        {train.realTime || (agencyMeta.showTripIDOnScheduled && !train.realTime)
                          ? agencyMeta.tripIDPrefix
                          : ""}
                        {train.realTime || (agencyMeta.showTripIDOnScheduled && !train.realTime)
                          ? agencyMeta.runNumberConverter
                            ? agencyMeta.runNumberConverter(train)
                            : train.runNumber
                          : ""}
                        {train.extra?.holidayChristmas ? " 🎄" : train.extra?.holidayGay ? " 🏳️‍🌈" : ""}
                        {!train.realTime && !train.cancelled ? <span className="noto-emoji-outline smaller-emoji"> 🕓 </span> : null}
                        {train.cancelled ? <span className="noto-emoji-outline smaller-emoji"> ❌ </span> : null}
                        {train.cancelled ? 'Cancelled' : null}
                      </p>
                      {train.extra?.info ? <p>{train.extra?.info}</p>: null}
                      {train.nextStop ? <SingleETAFinder train={train} stop={train.nextStop} /> : null}
                      <SingleETAFinder train={train} stop={train.finalStop} gapTop={train.nextStop} />
                    </span>
                  </div>
                </Link>
              );
            })
        )}
      </div>
    </main>
  );
};

export default Finder;
