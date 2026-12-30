import "./styles.css";
import { fetchLatest } from "./firestore-client.ts";
import { getQueryLeague, initLook, renderFooter, renderHeader } from "./format.ts";
import { mountSearch, typeToSearch } from "./item-search.ts";
import { watchStars } from "./favourites.ts";
import { keepFresh } from "./live.ts";
import type { LatestDocPayload } from "./types.ts";

// Shared by "How it works" and the 404 page: header, item search and footer around fixed text.
const league = getQueryLeague();
let data: LatestDocPayload | null = null;

initLook();
renderFooter();
renderHeader({ league, latestHourId: null });
const search = mountSearch(document.getElementById("header-search")!, { data: () => data, league: () => league });
typeToSearch(() => search);
watchStars();

let failed = false;

function show(d: LatestDocPayload): void {
  data = d;
  search.refresh();
  renderHeader({ league, latestHourId: d.hourId });
}

function load(): void {
  failed = false;
  fetchLatest(league)
    .then(show)
    .catch(() => {
      // The text on this page does not need prices, only the search stays empty until the next try.
      failed = true;
    });
}

load();
keepFresh({
  current: () => (data ? { league, data } : null),
  onTick: () => renderHeader({ league, latestHourId: data?.hourId ?? null }),
  onNew: show,
  failed: () => failed,
  retry: load,
});
