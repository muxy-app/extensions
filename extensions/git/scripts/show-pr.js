import { withPrLink } from "./lib/current.js";

withPrLink("Could not open the pull request", (url) => muxy.app.openExternal(url));
