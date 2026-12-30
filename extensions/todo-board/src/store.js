// Keeps one board in step with its file. It has no DOM or `muxy` dependency:
// `files` provides `read(path)`, resolving to the text or null when there is no
// such file, and `write(path, text)`.
//
// The file is the only copy that counts. Before every write the file is read
// again, and it is only replaced while it still holds the text this board was
// read from. Anything else is a conflict the user settles.

import { keep_ids } from "./board/edit.js";
import { parse_board, write_board } from "./board/parse.js";

const UNDO_LIMIT = 200;
const message_of = (error) => String(error?.message ?? error).split("\n")[0];

export class BoardStore {
  /** `on_change(reason)` runs after every change; the reason is "external" when the file changed under the board. */
  constructor(files, path, on_change = () => {}) {
    this.files = files;
    this.path = path;
    this.on_change = on_change;
    // "loading", "ready", "missing", or "error" when the file can't be read.
    this.status = "loading";
    this.error = null;
    this.board = null;
    // The file's text as last read or written; null while it doesn't exist.
    this.base = null;
    // Why the last save didn't happen.
    this.save_error = null;
    // `{ theirs, overwritten }`: the file's text that this board would replace,
    // or already replaced because it changed while a write was under way.
    this.conflict = null;
    this.saving = null;
    // The text of the write under way, and what else the file held meanwhile.
    this.writing = null;
    this.seen = null;
    // Boards before and after each edit, for undo and redo.
    this.past = [];
    this.future = [];
    // Counts everything that makes an older read of the file outdated.
    this.revision = 0;
  }

  get text() {
    return this.board ? write_board(this.board) : null;
  }

  /** Whether the board holds edits the file doesn't, or a conflict to settle. */
  get dirty() {
    return this.conflict !== null || (this.board !== null && this.text !== this.base);
  }

  /** Reads the file and takes in, or flags, what changed in it. */
  async refresh() {
    let disk;
    let revision;
    do {
      revision = this.revision;
      try {
        disk = await this.files.read(this.path);
      } catch (error) {
        // A board already open stays usable; its next save reads the file again.
        if (this.status !== "loading" && this.status !== "error") return;
        this.status = "error";
        this.error = message_of(error);
        this.on_change();
        return;
      }
      // Read before or during a write that has ended since: read again.
    } while (revision !== this.revision);

    if (this.writing !== null) {
      if (disk !== null && disk !== this.base && disk !== this.writing) this.seen = disk;
    } else if (this.conflict) {
      if (disk === this.conflict.theirs) return;
      if (disk === this.base) {
        // Changed back: nothing is in the way of the edits any more.
        if (this.conflict.overwritten) return;
        this.conflict = null;
        await this.save();
        return;
      }
      if (disk === this.text && !this.conflict.overwritten) this.settle(disk);
      else this.conflict = { theirs: disk, overwritten: false };
      this.on_change();
    } else if (disk === this.base && this.status !== "loading" && this.status !== "error") {
      return;
    } else if (this.dirty) {
      if (disk === this.text) this.settle(disk);
      else this.conflict = { theirs: disk, overwritten: false };
      this.on_change();
    } else {
      this.forget();
      this.show(disk);
      this.base = disk;
      this.on_change("external");
    }
  }

  /** Shows `text` as the board, keeping the ids of cards still in it. */
  show(text) {
    this.error = null;
    if (text === null) {
      this.status = "missing";
      this.board = null;
      return;
    }
    const board = parse_board(text);
    this.board = this.board ? keep_ids(board, this.board) : board;
    this.status = "ready";
  }

  settle(disk) {
    this.base = disk;
    this.conflict = null;
    this.save_error = null;
  }

  /** Applies `edit(board)` and saves it. A BoardError from the edit is thrown and changes nothing. */
  apply(edit) {
    if (this.status !== "ready" || this.conflict) return Promise.resolve();
    const board = edit(this.board);
    if (board === this.board) return Promise.resolve();
    this.past = [...this.past.slice(1 - UNDO_LIMIT), this.board];
    this.future = [];
    this.board = board;
    return this.save();
  }

  undo() {
    return this.travel(this.past, this.future);
  }

  redo() {
    return this.travel(this.future, this.past);
  }

  travel(from, to) {
    if (this.status !== "ready" || this.conflict || !from.length) return Promise.resolve();
    to.push(this.board);
    this.board = from.pop();
    return this.save();
  }

  /** Snapshots of a file that has since changed would overwrite that change. */
  forget() {
    this.past.length = 0;
    this.future.length = 0;
  }

  /** Creates the missing file. If one appeared meanwhile, shows that instead. */
  async create(text) {
    await this.refresh();
    if (this.status !== "missing") return;
    this.show(text);
    await this.save();
  }

  save() {
    this.save_error = null;
    this.saving ??= this.write_changes().finally(() => {
      this.saving = null;
      this.on_change();
    });
    this.on_change();
    return this.saving;
  }

  /** Writes until the file holds the board, including edits made meanwhile. */
  async write_changes() {
    try {
      while (!this.conflict && this.board && this.text !== this.base) {
        const disk = await this.files.read(this.path);
        if (disk !== this.base) {
          this.revision += 1;
          if (disk === this.text) this.base = disk;
          else this.conflict = { theirs: disk, overwritten: false };
          continue;
        }
        await this.write(this.text);
      }
    } catch (error) {
      this.save_error = message_of(error);
    }
  }

  async write(text) {
    this.revision += 1;
    this.writing = text;
    this.seen = null;
    try {
      await this.files.write(this.path, text);
      this.base = text;
      // The write may have waited for the user's permission, long enough for
      // someone else to change the file it then replaced.
      if (this.seen !== null) this.conflict = { theirs: this.seen, overwritten: true };
    } finally {
      this.writing = null;
      this.revision += 1;
    }
  }

  /** Settles a conflict by keeping this board. */
  keep_mine() {
    if (!this.conflict) return Promise.resolve();
    if (!this.conflict.overwritten) this.base = this.conflict.theirs;
    this.conflict = null;
    this.revision += 1;
    return this.save();
  }

  /** Settles a conflict, or a failed save, by dropping this board's edits. */
  take_theirs() {
    const text = this.conflict ? this.conflict.theirs : this.base;
    if (!this.conflict?.overwritten) this.base = text;
    this.conflict = null;
    this.save_error = null;
    this.revision += 1;
    this.forget();
    this.show(text);
    // Text that was overwritten has to be written back.
    return this.save();
  }
}
