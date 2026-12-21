import { withPrLink } from "./lib/current.js";
import { copy } from "./lib/sync.js";

withPrLink("Could not copy the pull request link", (url) => copy(url, "Copied pull request link"));
