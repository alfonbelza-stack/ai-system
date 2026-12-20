import { google } from "googleapis";
import { prop } from "./config";

let sheetsClient;

function getSheets() {
  if (sheetsClient) return sheetsClient;

  const privateKey = prop("GOOGLE_PRIVATE_KEY")
    .replace(/\\n/g, "\n");

  const auth = new google.auth.JWT({
    email: prop("GOOGLE_CLIENT_EMAIL"),
    key: privateKey,
    scopes: [
      "https://www.googleapis.com/auth/spreadsheets"
    ]
  });

  sheetsClient = google.sheets({
    version: "v4",
    auth
  });

  return sheetsClient;
}

export async function readRange(range) {
  const sheets = getSheets();

  const result = await sheets.spreadsheets.values.get({
    spreadsheetId: prop("SPREADSHEET_ID"),
    range,
    valueRenderOption: "UNFORMATTED_VALUE"
  });

  return result.data.values || [];
}

export async function writeRange(range, values) {
  const sheets = getSheets();

  await sheets.spreadsheets.values.update({
    spreadsheetId: prop("SPREADSHEET_ID"),
    range,
    valueInputOption: "RAW",
    requestBody: { values }
  });
}

export async function appendRows(range, values) {
  const sheets = getSheets();

  return sheets.spreadsheets.values.append({
    spreadsheetId: prop("SPREADSHEET_ID"),
    range,
    valueInputOption: "RAW",
    insertDataOption: "INSERT_ROWS",
    requestBody: { values }
  });
}

export async function getSheetRows(sheetName) {
  return readRange(`'${sheetName}'!A:Z`);
}

export async function findRowByValue(sheetName, column, value) {
  const rows = await getSheetRows(sheetName);
  const target = String(value || "").trim().toLowerCase();

  for (let i = 0; i < rows.length; i++) {
    if (
      String(rows[i][column - 1] || "")
        .trim()
        .toLowerCase() === target
    ) {
      return {
        row: i + 1,
        values: rows[i]
      };
    }
  }

  return null;
}

export async function updateCells(sheetName, row, startColumn, values) {
  const columnName = numberToColumn(startColumn);
  const endColumn = numberToColumn(startColumn + values.length - 1);

  return writeRange(
    `'${sheetName}'!${columnName}${row}:${endColumn}${row}`,
    [values]
  );
}

export function numberToColumn(number) {
  let result = "";

  while (number > 0) {
    const remainder = (number - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    number = Math.floor((number - 1) / 26);
  }

  return result;
}
