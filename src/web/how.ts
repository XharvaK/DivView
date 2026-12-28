import "./styles.css";
import { fetchLatest } from "./firestore-client.ts";
import { getQueryLeague, initLook, itemHref, renderFooter, renderHeader } from "./format.ts";
import { focusOnSlash, mountItemSearch } from "./item-search.ts";
import type { LatestDocPayload } from "./types.ts";

// Shared by "How it works" and the 404 page: header, item search and footer around fixed text.
const league = getQueryLeague();
let data: LatestDocPayload | null = null;

initLook();
renderFooter();
renderHeader({ league, latestHourId: null });
focusOnSlash(
  mountItemSearch(document.getElementById("header-search")!, {
    label: "Find an item",
    placeholder: "Search",
    items: () => data?.items ?? [],
    onPick: (it) => {
      location.href = itemHref(it.s, league);
    },
  }),
);

fetchLatest(league)
  .then((d) => {
    data = d;
    renderHeader({ league, latestHourId: d.hourId });
  })
  .catch(() => {
    const line = document.querySelector(".league-line span");
    if (line) line.textContent = "";
  });
