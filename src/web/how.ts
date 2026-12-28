import "./styles.css";
import { fetchLatest } from "./firestore-client.ts";
import { getQueryLeague, initLook, renderFooter, renderHeader } from "./format.ts";

const league = getQueryLeague();
initLook();
renderFooter();
renderHeader({ league, latestHourId: null, forceLate: false });

fetchLatest(league)
  .then((data) => {
    renderHeader({ league, latestHourId: data.hourId, forceLate: false });
  })
  .catch(() => {
    const when = document.querySelector(".when");
    if (when) when.textContent = "";
  });
