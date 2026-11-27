import path from "path";
import fs from "fs";
import ExcelJS from "exceljs";

const BASE_TEMPLATE = path.join(__dirname, "../assets/forms/SF6-official.xlsx");
const OUTPUT_TEMPLATE = path.join(__dirname, "../assets/forms/SF6-Summarized-Report-on-Promotion.xlsx");
const SHEET_NAME = "School Form 6 (SF6)";

// The official K-12 workbook has six grade groups (Grades 1-6 / 7-12).
// SMART is JHS-only, so the generated form keeps four grade groups
// (Grades 7-10) + TOTAL — 17 columns instead of 23.
const REMOVE_START_COL = 15;
const REMOVE_COL_COUNT = 6;

interface GradeColumn {
  key: string;
  male: number;
  female: number;
  total: number;
}

const GRADE_COLUMNS: GradeColumn[] = [
  { key: "G7", male: 3, female: 4, total: 5 },
  { key: "G8", male: 6, female: 7, total: 8 },
  { key: "G9", male: 9, female: 10, total: 11 },
  { key: "G10", male: 12, female: 13, total: 14 },
  { key: "TOTAL", male: 15, female: 16, total: 17 },
];

const DATA_ROWS: Array<{ key: string; row: number }> = [
  { key: "PROMOTED", row: 11 },
  { key: "CONDITIONAL", row: 12 },
  { key: "RETAINED", row: 13 },
  { key: "DNME", row: 15 },
  { key: "FS", row: 17 },
  { key: "S", row: 19 },
  { key: "VS", row: 22 },
  { key: "O", row: 24 },
  { key: "TOTAL", row: 26 },
];

const VERTICAL_DATA_SPANS: Array<[number, number]> = [
  [15, 16],
  [17, 18],
  [19, 21],
  [22, 23],
  [24, 25],
];

function columnLetter(col: number): string {
  let letter = "";
  let n = col;
  while (n > 0) {
    const rem = (n - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    n = Math.floor((n - 1) / 26);
  }
  return letter;
}

async function main(): Promise<void> {
  if (!fs.existsSync(BASE_TEMPLATE)) {
    throw new Error(`Missing official SF6 base template: ${BASE_TEMPLATE}`);
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(BASE_TEMPLATE);

  const worksheet =
    workbook.getWorksheet(SHEET_NAME) ??
    workbook.worksheets.find((sheet) => sheet.name.trim() === SHEET_NAME);

  if (!worksheet) {
    throw new Error(`Sheet "${SHEET_NAME}" not found in ${BASE_TEMPLATE}`);
  }

  if (worksheet.name !== SHEET_NAME) {
    worksheet.name = SHEET_NAME;
  }

  // Capture widths before removing the SHS/upper-grade groups.
  const widths: Array<number | undefined> = [];
  for (let col = 1; col <= 23; col++) widths.push(worksheet.getColumn(col).width);

  // Merge ranges shift when columns are spliced, so rebuild them from scratch
  // against the new 17-column layout.
  for (const range of [...(worksheet.model.merges ?? [])]) {
    worksheet.unMergeCells(range);
  }

  worksheet.spliceColumns(REMOVE_START_COL, REMOVE_COL_COUNT);

  const keptWidths = [
    ...widths.slice(0, 14),
    ...widths.slice(REMOVE_START_COL + REMOVE_COL_COUNT - 1, 23),
  ];
  keptWidths.forEach((width, index) => {
    if (width) worksheet.getColumn(index + 1).width = width;
  });

  // Header fields
  worksheet.getCell("B5").value = "School ID";
  worksheet.getCell("E5").value = "{{SCHOOL_ID}}";
  worksheet.getCell("H5").value = "Region";
  worksheet.getCell("J5").value = "{{REGION}}";
  worksheet.getCell("M5").value = "Division";
  worksheet.getCell("O5").value = "{{DIVISION}}";
  worksheet.getCell("O5").style = { ...worksheet.getCell("J5").style };

  worksheet.getCell("B7").value = "School Name";
  worksheet.getCell("D7").value = "{{SCHOOL_NAME}}";
  worksheet.getCell("K7").value = "District";
  worksheet.getCell("M7").value = "{{DISTRICT}}";
  worksheet.getCell("O7").value = "School Year";
  worksheet.getCell("P7").value = "{{SCHOOL_YEAR}}";

  // Grade headers: the official K-12 workbook labels these "GRADE 1 /GRADE 7"
  // etc. — rewrite them for the JHS years SMART actually reports.
  const gradeHeaders = [
    { cell: "C9", label: "GRADE 7" },
    { cell: "F9", label: "GRADE 8" },
    { cell: "I9", label: "GRADE 9" },
    { cell: "L9", label: "GRADE 10" },
    { cell: "O9", label: "TOTAL" },
  ];
  for (const { cell, label } of gradeHeaders) worksheet.getCell(cell).value = label;

  const subHeaders = ["MALE", "FEMALE", "TOTAL"];
  for (let group = 0; group < 5; group++) {
    for (let i = 0; i < subHeaders.length; i++) {
      worksheet.getCell(10, 3 + group * 3 + i).value = subHeaders[i];
    }
  }

  let placeholderCount = 0;
  for (const row of DATA_ROWS) {
    for (const grade of GRADE_COLUMNS) {
      worksheet.getCell(row.row, grade.male).value = `{{${grade.key}_${row.key}_M}}`;
      worksheet.getCell(row.row, grade.female).value = `{{${grade.key}_${row.key}_F}}`;
      worksheet.getCell(row.row, grade.total).value = `{{${grade.key}_${row.key}_T}}`;
      placeholderCount += 3;
    }
  }

  const mergeRanges: string[] = [
    "A1:Q1",
    "A2:Q2",
    "A3:Q3",
    "A4:Q4",
    "B5:D5",
    "E5:G5",
    "H5:I5",
    "J5:L5",
    "M5:N5",
    "O5:Q5",
    "B7:C7",
    "D7:J7",
    "K7:L7",
    "M7:N7",
    "P7:Q7",
    "A9:B10",
    "C9:E9",
    "F9:H9",
    "I9:K9",
    "L9:N9",
    "O9:Q9",
    "A11:B11",
    "A12:B12",
    "A13:B13",
    "A14:B14",
    "A15:B16",
    "A17:B18",
    "A19:B21",
    "A22:B23",
    "A24:B25",
    "A26:B26",
    "L30:Q30",
    "B32:Q32",
  ];

  // The official workbook puts the superintendent label in a column that the
  // SHS-group removal drops; re-center it under "Noted by:".
  worksheet.getCell("L30").value = "SCHOOLS DIVISION SUPERINTENDENT";
  worksheet.getCell("L30").style = { ...worksheet.getCell("J30").style };

  for (const [startRow, endRow] of VERTICAL_DATA_SPANS) {
    for (let col = 3; col <= 17; col++) {
      const letter = columnLetter(col);
      mergeRanges.push(`${letter}${startRow}:${letter}${endRow}`);
    }
  }

  for (const range of mergeRanges) worksheet.mergeCells(range);

  await workbook.xlsx.writeFile(OUTPUT_TEMPLATE);

  console.log(`Wrote ${OUTPUT_TEMPLATE}`);
  console.log(`Inserted ${placeholderCount} placeholders into sheet "${SHEET_NAME}"`);
}

main().catch((error) => {
  console.error("Failed to generate SF6 template:", error);
  process.exit(1);
});
