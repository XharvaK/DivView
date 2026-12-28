import "./styles.css";
import { fetchLatest } from "./firestore-client.ts";
import { getQueryLeague, initLook, renderFooter, renderHeader } from "./format.ts";
import { mountSearch, typeToSearch } from "./item-search.ts";
import { watchStars } from "./favourites.ts";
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

fetchLatest(league)
  .then((d) => {
    data = d;
    search.refresh();
    renderHeader({ league, latestHourId: d.hourId });
  })
  .catch(() => {
    // The text on this page does not need prices, only the search stays empty.
  });
