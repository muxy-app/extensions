import "@/shared/base.css";
import "@/shared/controls.css";
import "@/diff/diff.css";
import { DiffApp } from "@/diff/app";
import { warmWorkers } from "@/diff/workers";
import { watchInterfaceSize } from "@/shared/interface-size";

watchInterfaceSize();

const root = document.getElementById("root");
if (root) {
  void new DiffApp(root).start();
  warmWorkers();
}
