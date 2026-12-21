import { withBranch } from "./lib/current.js";
import { copy } from "./lib/sync.js";

withBranch("Could not copy the branch name", (branch) => copy(branch, `Copied ${branch}`));
