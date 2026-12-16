/**
 * The Office parsers, in a process of their own.
 *
 * Plain `.mjs` rather than TypeScript on purpose: this file is spawned by path
 * at runtime, outside the bundle, so it cannot import anything that needs
 * compiling. Every limit it applies is passed in from `lib/adapters/server.ts`
 * instead of being declared here, so there is still one source of truth.
 *
 * It exists so a parse can be *stopped* — on time, and on memory.
 *
 * A thread would be cheaper and was the first version. It is not enough: a
 * worker's `resourceLimits` is accepted, reported back correctly, and then
 * ignored, so the memory ceiling it appears to set does not exist. A process
 * started with `--max-old-space-size` genuinely dies at its limit, measured at
 * 662 ms, and the parent sees a clean exit it can identify. The cost is about
 * 56 ms more than a thread on every Office upload, on work that already takes
 * hundreds of milliseconds.
 *
 * It deliberately does *not* sanitize. Word's HTML goes back raw and through
 * the same DOMPurify pass as Markdown, so there is one place where document
 * policy is applied rather than two.
 */

// A builtin, so this stays free of anything that would need bundling.
import { pathToFileURL } from "node:url";


/**
 * ExcelJS hands back a union of primitives and small objects — formulas, rich
 * text, hyperlinks, errors. The preview only shows the resolved value.
 */
function cellToString(value) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) {
      return value.richText.map((run) => String(run.text ?? "")).join("");
    }
    // Formulas: what Excel last computed, not the expression.
    if ("result" in value) return cellToString(value.result);
    if ("text" in value) return String(value.text ?? "");
    if ("error" in value) return String(value.error);
    return "";
  }
  return String(value);
}

async function parseXlsx(bytes, limits, notices) {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);

  const worksheets = workbook.worksheets.slice(0, limits.maxSheets);
  if (workbook.worksheets.length > worksheets.length) {
    notices.push(
      `This workbook has ${workbook.worksheets.length} sheets; showing the first ${worksheets.length}.`,
    );
  }

  let cellBudget = limits.maxCells;
  let budgetExhausted = false;

  const sheets = worksheets.map((worksheet) => {
    const columnCount = Math.min(worksheet.columnCount, limits.maxColumns);
    if (worksheet.columnCount > columnCount) {
      notices.push(
        `"${worksheet.name}" has ${worksheet.columnCount} columns; showing the first ${columnCount}.`,
      );
    }

    const rows = [];
    let totalRows = 0;

    worksheet.eachRow({ includeEmpty: true }, (row) => {
      totalRows += 1;
      if (rows.length >= limits.maxRows) return;
      if (cellBudget < columnCount) {
        budgetExhausted = true;
        return;
      }

      const cells = [];
      for (let column = 1; column <= columnCount; column += 1) {
        cells.push(cellToString(row.getCell(column).value));
      }
      cellBudget -= columnCount;
      // Ragged rows render fine and keep wide-but-sparse sheets readable.
      while (cells.length > 0 && cells[cells.length - 1] === "") cells.pop();
      rows.push(cells);
    });

    if (totalRows > rows.length) {
      notices.push(
        `"${worksheet.name}": showing the first ${rows.length.toLocaleString()} of ${totalRows.toLocaleString()} rows.`,
      );
    }

    return { name: worksheet.name, rows, totalRows };
  });

  if (budgetExhausted) {
    notices.push(
      `Preview truncated at ${limits.maxCells.toLocaleString()} cells.`,
    );
  }

  if (sheets.length === 0) throw new Error("This workbook has no sheets.");

  return { kind: "sheet", sheets };
}

/**
 * The pre-2007 format, which is not a zip of XML but an OLE compound document
 * holding BIFF records — a different file that happens to open in the same
 * application.
 *
 * `exceljs` does not read it, so this is the one place a second spreadsheet
 * library earns its keep. It runs here, in the same child process, under the
 * same wall-clock and heap ceilings as everything else: a parser this old is
 * exactly the sort that should not be trusted with an unbounded amount of a
 * stranger's file.
 *
 * The budgets and the notices are deliberately identical to the modern path.
 * A reader should not be able to tell from the preview which of the two
 * parsers produced it.
 */
async function parseXls(bytes, limits, notices) {
  const XLSX = await import("xlsx");

  let book;
  try {
    book = XLSX.read(bytes, {
      type: "buffer",
      // None of these are rendered, and each is work and memory spent on a
      // file we only ever show as text.
      cellFormula: false,
      cellHTML: false,
      cellStyles: false,
    });
  } catch (cause) {
    /*
     * A password-protected .xls does not announce itself the way a modern one
     * does. `lib/encrypted.ts` looks for an `EncryptedPackage` stream, which
     * is the OOXML mechanism; BIFF uses a FILEPASS record instead, so the file
     * reaches the parser and the parser is what notices. Recognised here so it
     * gets the same explanation as its modern equivalent rather than reading
     * as a corrupt file.
     */
    if (/password|encrypt/i.test(String(cause?.message ?? cause))) {
      const error = new Error("This file is password-protected.");
      error.name = "EncryptedFileError";
      throw error;
    }
    throw cause;
  }

  const names = book.SheetNames.slice(0, limits.maxSheets);
  if (book.SheetNames.length > names.length) {
    notices.push(
      `This workbook has ${book.SheetNames.length} sheets; showing the first ${names.length}.`,
    );
  }

  let cellBudget = limits.maxCells;
  let budgetExhausted = false;

  const sheets = names.map((name) => {
    const worksheet = book.Sheets[name];
    const range = XLSX.utils.decode_range(worksheet["!ref"] ?? "A1:A1");
    const totalRows = range.e.r + 1;
    const totalColumns = range.e.c + 1;

    const columnCount = Math.min(totalColumns, limits.maxColumns);
    if (totalColumns > columnCount) {
      notices.push(
        `"${name}" has ${totalColumns} columns; showing the first ${columnCount}.`,
      );
    }

    const rows = [];
    for (let r = range.s.r; r <= range.e.r; r += 1) {
      if (rows.length >= limits.maxRows) break;
      if (cellBudget < columnCount) {
        budgetExhausted = true;
        break;
      }

      const cells = [];
      for (let c = 0; c < columnCount; c += 1) {
        const cell = worksheet[XLSX.utils.encode_cell({ r, c: range.s.c + c })];
        // `w` is the formatted text Excel would show — a date as a date rather
        // than as a serial number. `v` is the fallback for cells that carry no
        // formatting.
        cells.push(cell ? String(cell.w ?? cell.v ?? "") : "");
      }
      cellBudget -= columnCount;
      while (cells.length > 0 && cells[cells.length - 1] === "") cells.pop();
      rows.push(cells);
    }

    if (totalRows > rows.length) {
      notices.push(
        `"${name}": showing the first ${rows.length.toLocaleString()} of ${totalRows.toLocaleString()} rows.`,
      );
    }

    return { name, rows, totalRows };
  });

  if (budgetExhausted) {
    notices.push(
      `Preview truncated at ${limits.maxCells.toLocaleString()} cells.`,
    );
  }

  if (sheets.length === 0) throw new Error("This workbook has no sheets.");

  return { kind: "sheet", sheets };
}

/**
 * What an archive says it contains, without opening it.
 *
 * Entry names and sizes, read from the zip's own central directory — the same
 * bookkeeping `lib/zip-guard.ts` reads, and the same thing the archive viewer
 * puts on screen for any .zip. It is structure, not content: the parts of an
 * OOXML document are named by the format, so this reports `word/document.xml`
 * and its size, never a byte of what the document says.
 *
 * It exists for one question. When mammoth reads a document and finds no text
 * in it, either the archive never gave up the part that holds the text, or it
 * did and something downstream lost it. A size answers that outright.
 */
function describeArchive(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const EOCD = 0x06054b50;
  const CENTRAL = 0x02014b50;

  let eocd = -1;
  const floor = Math.max(0, bytes.length - 65558);
  for (let at = bytes.length - 22; at >= floor; at -= 1) {
    if (view.getUint32(at, true) === EOCD) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) return "no end-of-central-directory record";

  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  const parts = [];
  for (let index = 0; index < count && at + 46 <= bytes.length; index += 1) {
    if (view.getUint32(at, true) !== CENTRAL) {
      parts.push("(central directory ends early)");
      break;
    }
    const compressed = view.getUint32(at + 20, true);
    const uncompressed = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const name = new TextDecoder().decode(
      bytes.subarray(at + 46, at + 46 + nameLength),
    );
    parts.push(`${name} ${compressed}->${uncompressed}B`);
    at += 46 + nameLength + extraLength + commentLength;
  }
  return `${count} entries: ${parts.join(", ")}`;
}

async function parseDocx(bytes, limits, notices) {
  const mammoth = (await import("mammoth")).default;

  // mammoth's Node build only unzips from a path or a real Buffer, so this is
  // a genuine conversion rather than a cast.
  const { value, messages } = await mammoth.convertToHtml({
    buffer: Buffer.from(bytes),
  });

  // Mammoth is chatty about unmapped styles; a handful is context, the rest is
  // noise.
  const warnings = [...new Set(messages.map((message) => message.message))];
  for (const warning of warnings.slice(0, 3)) notices.push(warning);
  if (warnings.length > 3) {
    notices.push(`…and ${warnings.length - 3} more conversion warnings.`);
  }

  if (value.trim() === "") {
    /*
     * "Empty" is a conclusion, and on its own it is useless.
     *
     * This fires on the deployment while the same file, the same mammoth and
     * the same code produce a heading and two paragraphs in CI — so the one
     * thing worth knowing is what mammoth was actually handed and what it
     * said about it. Without that, each attempt at the cause costs a release.
     *
     * None of it is file content: a byte count, the four bytes every zip
     * starts with, and mammoth's own messages. The browser never sees this
     * either — `app/actions/preview.ts` answers a parse failure with its own
     * sentence and logs the rest for whoever is reading the server.
     */
    const signature = Array.from(bytes.slice(0, 4))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join(" ");
    const said = warnings.length > 0 ? warnings.join(" | ") : "nothing";

    /*
     * The question this answers, and the only one left.
     *
     * The bytes arrive whole and mammoth converts them to nothing without a
     * word of complaint, which splits two very different faults: either it
     * cannot read the document at all, or it reads it and the conversion to
     * HTML produces nothing. `extractRawText` goes through the same reader
     * and skips the conversion, so text here means the document was read and
     * the fault is downstream of it; no text means the archive never gave up
     * its contents.
     *
     * It costs one more pass over a file already in memory, and only on a
     * path that has already failed.
     */
    let raw;
    try {
      const plain = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
      raw = `${plain.value.length} characters`;
    } catch (error) {
      raw = `threw ${error instanceof Error ? error.message : String(error)}`;
    }

    throw new Error(
      `This document appears to be empty. ` +
        `${bytes.length} bytes, starting ${signature}; ` +
        `mammoth returned ${value.length} characters and said: ${said}; ` +
        `raw text: ${raw}; archive: ${describeArchive(bytes)}`,
    );
  }

  let html = value;
  if (html.length > limits.maxHtmlBytes) {
    // Cutting mid-tag is fine: DOMPurify parses and re-serializes on the main
    // thread, so the truncated markup comes back balanced.
    html = html.slice(0, limits.maxHtmlBytes);
    notices.push("Document is very large; the preview has been truncated.");
  }

  // Raw. The sanitizing pass lives on the other side.
  return { kind: "raw-html", html };
}

/**
 * `xlsx` routes by what the bytes are, not by what the name says.
 *
 * A pre-2007 file renamed to `.xlsx` is common enough to be worth handling:
 * it arrives as an OLE compound document, `exceljs` cannot read it, and the
 * user gets a parser error about a file that is perfectly fine. Sniffing the
 * OLE signature and handing it to the older parser opens it instead. The
 * reverse — a real `.xlsx` named `.xls` — needs nothing, because SheetJS
 * reads both.
 */
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

async function parseSpreadsheet(bytes, limits, notices) {
  const isOle = OLE_SIGNATURE.every((byte, index) => bytes[index] === byte);
  return isOle
    ? parseXls(bytes, limits, notices)
    : parseXlsx(bytes, limits, notices);
}

const PARSERS = { xlsx: parseSpreadsheet, xls: parseXls, docx: parseDocx };

/*
 * The input arrives over IPC rather than as `workerData`, and the channel is
 * configured for structured clone on the parent's side — the default JSON
 * serialization would turn several megabytes of file into a number-keyed
 * object, which is both enormous and lossy.
 */
/**
 * Sends the reply and only then exits.
 *
 * `process.send` is asynchronous, so exiting on the next line drops whatever
 * has not been flushed. Small replies survived that and large ones did not —
 * a workbook at the 100,000-cell budget simply never arrived, and the parent
 * saw a child that died without speaking. The callback fires once the message
 * is actually on the channel.
 */
function reply(payload) {
  process.send(payload, () => process.exit(0));
}

/**
 * Whether a failure is the file's fault or ours.
 *
 * A parser cannot report on a file it never loaded. When a dependency is
 * missing from the deployed bundle the dynamic import throws *inside* the same
 * try that catches parse errors, so "exceljs is not here" came back looking
 * exactly like "this workbook is malformed" — and the user was told their
 * perfectly good file might be corrupt.
 *
 * Exported for its own test: this is a classification, and classifications are
 * worth checking directly rather than through a deployment that has to be
 * broken first.
 */
export function unavailable(error) {
  if (error?.code === "ERR_MODULE_NOT_FOUND") return true;
  return /cannot find (module|package)/i.test(String(error?.message ?? ""));
}

/**
 * Registered only when this file is run as a program.
 *
 * Importing it used to install this handler in whatever process did the
 * importing — and `reply` ends with `process.exit(0)`, so the next IPC message
 * that process received killed it. A test that imported the classification
 * function above took down its own Playwright worker with "exited
 * unexpectedly (code=0)", which is a fair description of being shot by a
 * module it read.
 *
 * A file meant to be spawned should not act when it is merely read.
 */
const runAsProgram =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (runAsProgram)
  process.on("message", async ({ formatId, bytes, limits }) => {
    const notices = [];

    try {
      const parser = PARSERS[formatId];
      if (!parser) throw new Error(`${formatId} has no server parser`);
      const result = await parser(bytes, limits, notices);
      reply({ ok: true, result, notices });
    } catch (error) {
      /*
       * Reported rather than thrown, so the runner sees a normal reply and not
       * a crash it has to interpret. A parser error can quote file contents,
       * so the caller logs it and shows something generic.
       */
      reply({
        ok: false,
        // A name the runner maps to its own class, so the two opposite claims
        // — "we could not load the parser" and "the parser refused the file" —
        // stay apart all the way to the message a person reads.
        name: unavailable(error)
          ? "ParserUnavailable"
          : (error?.constructor?.name ?? "Error"),
        message: String(error?.message ?? error),
      });
    }
  });
