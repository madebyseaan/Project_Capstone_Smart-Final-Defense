import { useRef } from "react";
import { ArrowLeft, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { printForm } from "@/lib/printForm";
import type { Sf6Data, Sf6Descriptors, Sf6GradeAggregate } from "@/lib/api";

interface SF6FormProps {
  sf6Data: Sf6Data;
  onBack: () => void;
}

const GRADE_LEVELS = [
  { key: "GRADE_7", label: "GRADE 7" },
  { key: "GRADE_8", label: "GRADE 8" },
  { key: "GRADE_9", label: "GRADE 9" },
  { key: "GRADE_10", label: "GRADE 10" },
] as const;

const DESCRIPTORS = [
  { key: "DNME", label: "Did Not Meet Expectations", range: "(74 and below)" },
  { key: "FS", label: "Fairly Satisfactory", range: "(75-79)" },
  { key: "S", label: "Satisfactory", range: "(80-84)" },
  { key: "VS", label: "Very Satisfactory", range: "(85-89)" },
  { key: "O", label: "Outstanding", range: "(90-100)" },
] as const;

interface CountTriple {
  male: number;
  female: number;
  total: number;
}

const EMPTY: CountTriple = { male: 0, female: 0, total: 0 };

function statusTriple(agg: Sf6GradeAggregate | undefined, status: "promoted" | "conditional" | "retained"): CountTriple {
  if (!agg) return EMPTY;
  return {
    male: agg.male?.[status] ?? 0,
    female: agg.female?.[status] ?? 0,
    total: agg[status] ?? 0,
  };
}

function totalsFromSummary(data: Sf6Data, status: "promoted" | "conditional" | "retained"): CountTriple {
  return {
    male: data.summary.male?.[status] ?? 0,
    female: data.summary.female?.[status] ?? 0,
    total: data.summary[status] ?? 0,
  };
}

function descriptorTriple(
  source: { descriptors?: Sf6Descriptors } | undefined,
  code: (typeof DESCRIPTORS)[number]["key"],
): CountTriple {
  if (!source) return EMPTY;
  return source.descriptors?.[code] ?? EMPTY;
}

function CountRow({
  label,
  sublabel,
  values,
  bold = false,
}: {
  label: string;
  sublabel?: string;
  values: CountTriple[];
  bold?: boolean;
}) {
  return (
    <tr className={bold ? "font-bold bg-gray-100" : undefined}>
      <td className="border border-black px-1.5 py-[3px] text-left" colSpan={2}>
        {label}
        {sublabel ? <span className="block text-[8px] font-normal">{sublabel}</span> : null}
      </td>
      {values.map((value, index) => (
        <td key={index} className="border border-black px-1 py-[3px] text-center">
          {value.male}
        </td>
      ))}
      {values.map((value, index) => (
        <td key={`f-${index}`} className="border border-black px-1 py-[3px] text-center">
          {value.female}
        </td>
      ))}
      {values.map((value, index) => (
        <td key={`t-${index}`} className="border border-black px-1 py-[3px] text-center">
          {value.total}
        </td>
      ))}
    </tr>
  );
}

function SubHeaderRow() {
  return (
    <tr className="bg-gray-200 font-semibold">
      <td className="border border-black px-1 py-1" />
      <td className="border border-black px-1 py-1" />
      {GRADE_LEVELS.map((grade) => (
        <td key={`m-${grade.key}`} className="border border-black px-1 py-1 text-center">
          MALE
        </td>
      ))}
      {GRADE_LEVELS.map((grade) => (
        <td key={`f-${grade.key}`} className="border border-black px-1 py-1 text-center">
          FEMALE
        </td>
      ))}
      {GRADE_LEVELS.map((grade) => (
        <td key={`t-${grade.key}`} className="border border-black px-1 py-1 text-center">
          TOTAL
        </td>
      ))}
    </tr>
  );
}

export default function SF6Form({ sf6Data, onBack }: SF6FormProps) {
  const printRef = useRef<HTMLDivElement | null>(null);
  const noGrades = sf6Data.summary.noGrades ?? 0;
  const movement = sf6Data.summary.movement ?? { dropped: EMPTY, transferred: EMPTY };

  const grades = GRADE_LEVELS.map((grade) => sf6Data.byGradeLevel?.[grade.key]);

  const promoted = grades.map((agg) => statusTriple(agg, "promoted"));
  const conditional = grades.map((agg) => statusTriple(agg, "conditional"));
  const retained = grades.map((agg) => statusTriple(agg, "retained"));

  const gradeTotals = grades.map((agg) => ({
    male: (agg?.male?.promoted ?? 0) + (agg?.male?.conditional ?? 0) + (agg?.male?.retained ?? 0),
    female: (agg?.female?.promoted ?? 0) + (agg?.female?.conditional ?? 0) + (agg?.female?.retained ?? 0),
    total: (agg?.promoted ?? 0) + (agg?.conditional ?? 0) + (agg?.retained ?? 0),
  }));

  const summaryPromoted = totalsFromSummary(sf6Data, "promoted");
  const summaryConditional = totalsFromSummary(sf6Data, "conditional");
  const summaryRetained = totalsFromSummary(sf6Data, "retained");
  const summaryTotal: CountTriple = {
    male: summaryPromoted.male + summaryConditional.male + summaryRetained.male,
    female: summaryPromoted.female + summaryConditional.female + summaryRetained.female,
    total: summaryPromoted.total + summaryConditional.total + summaryRetained.total,
  };

  const handlePrint = () => {
    printForm(printRef.current, {
      styleId: "sf6-official-print-style",
      orientation: "landscape",
      extraCss: `
        .sf-print-container .sf6-official { padding: 4mm !important; }
        .sf-print-container .sf6-official table { table-layout: fixed !important; width: 100% !important; }
        .sf-print-container .sf6-official th,
        .sf-print-container .sf6-official td { border: 1px solid #000 !important; padding: 1.5px 3px !important; }
        .sf-print-container .sf6-official .sf6-table { font-size: 8pt !important; }
        .sf-print-container .sf6-official .sf6-title { font-size: 13pt !important; }
        .sf-print-container .sf6-official .sf6-subtitle { font-size: 10pt !important; }
        .sf-print-container .sf6-official .sf6-note { font-size: 7pt !important; }
      `,
    });
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3 print-hide">
        <div className="flex items-center gap-4">
          <Button variant="ghost" onClick={onBack}>
            <ArrowLeft className="w-4 h-4 mr-2" />
            Back
          </Button>
          <div>
            <h2 className="text-xl font-bold text-foreground">
              SF6 - Summarized Report on Promotion and Learning Progress &amp; Achievement
            </h2>
            <p className="text-sm text-muted-foreground">School Year: {sf6Data.schoolYear}</p>
          </div>
        </div>
        <Button onClick={handlePrint} size="sm" className="font-semibold text-xs shadow-sm shadow-primary/20">
          <Printer className="w-4 h-4 mr-2" />
          Print SF6
        </Button>
      </div>

      {noGrades > 0 && (
        <p className="text-xs text-muted-foreground print-hide">
          {noGrades} learner{noGrades === 1 ? "" : "s"} still have no encoded grades and are excluded from the
          promotion and proficiency totals.
        </p>
      )}

      <div ref={printRef}>
        <div className="sf6-official print-form bg-white text-gray-900 border-2 border-gray-400 shadow-xl p-5 mx-auto max-w-[1100px]">
          <div className="text-center leading-tight">
            <p className="text-[10px] font-semibold">Republic of the Philippines</p>
            <p className="text-[10px] font-semibold">Department of Education</p>
            <p className="sf6-title text-lg font-bold mt-1">School Form 6 (SF6)</p>
            <p className="sf6-subtitle text-sm font-bold">
              Summarized Report on Promotion and Learning Progress &amp; Achievement
            </p>
            <p className="sf6-note text-[9px]">Revised to conform with the instructions of DepEd Order 8, s. 2015</p>
          </div>

          <div className="mt-3 grid grid-cols-3 gap-x-4 gap-y-1 text-[10px]">
            <div className="flex items-end gap-1">
              <span className="whitespace-nowrap">School ID:</span>
              <span className="flex-1 border-b border-gray-600 font-semibold text-center">
                {sf6Data.schoolSettings?.schoolId || ""}
              </span>
            </div>
            <div className="flex items-end gap-1">
              <span className="whitespace-nowrap">Region:</span>
              <span className="flex-1 border-b border-gray-600 font-semibold text-center">
                {sf6Data.schoolSettings?.region || ""}
              </span>
            </div>
            <div className="flex items-end gap-1">
              <span className="whitespace-nowrap">Division:</span>
              <span className="flex-1 border-b border-gray-600 font-semibold text-center">
                {sf6Data.schoolSettings?.division || ""}
              </span>
            </div>
            <div className="col-span-2 flex items-end gap-1">
              <span className="whitespace-nowrap">School Name:</span>
              <span className="flex-1 border-b border-gray-600 font-semibold text-center">
                {sf6Data.schoolSettings?.schoolName || ""}
              </span>
            </div>
            <div className="flex items-end gap-1">
              <span className="whitespace-nowrap">School Year:</span>
              <span className="flex-1 border-b border-gray-600 font-semibold text-center">{sf6Data.schoolYear}</span>
            </div>
            <div className="col-span-2 flex items-end gap-1">
              <span className="whitespace-nowrap">District:</span>
              <span className="flex-1 border-b border-gray-600 font-semibold text-center">
                {sf6Data.schoolSettings?.district || ""}
              </span>
            </div>
          </div>

          <table className="sf6-table w-full border-collapse mt-3 text-[10px] leading-tight">
            <thead>
              <tr className="bg-gray-200 font-semibold">
                <td className="border border-black px-1.5 py-1 text-center align-middle" colSpan={2} rowSpan={2}>
                  SUMMARY TABLE
                </td>
                {GRADE_LEVELS.map((grade) => (
                  <td key={grade.key} className="border border-black px-1 py-1 text-center" colSpan={3}>
                    {grade.label}
                  </td>
                ))}
                <td className="border border-black px-1 py-1 text-center" colSpan={3}>
                  TOTAL
                </td>
              </tr>
              <SubHeaderRow />
            </thead>
            <tbody>
              <CountRow
                label="PROMOTED"
                values={[...promoted, summaryPromoted]}
              />
              <CountRow
                label="CONDITIONAL"
                values={[...conditional, summaryConditional]}
              />
              <CountRow
                label="RETAINED"
                values={[...retained, summaryRetained]}
              />
              <tr className="bg-gray-200 font-semibold">
                <td className="border border-black px-1.5 py-1 text-left" colSpan={2}>
                  LEARNING PROGRESS &amp; ACHIEVEMENT (based on Learners&apos; General Average)
                </td>
                {GRADE_LEVELS.map((grade) => (
                  <td key={`lm-${grade.key}`} className="border border-black px-1 py-1 text-center">
                    MALE
                  </td>
                ))}
                {GRADE_LEVELS.map((grade) => (
                  <td key={`lf-${grade.key}`} className="border border-black px-1 py-1 text-center">
                    FEMALE
                  </td>
                ))}
                {GRADE_LEVELS.map((grade) => (
                  <td key={`lt-${grade.key}`} className="border border-black px-1 py-1 text-center">
                    TOTAL
                  </td>
                ))}
              </tr>
              {DESCRIPTORS.map((descriptor) => (
                <CountRow
                  key={descriptor.key}
                  label={descriptor.label}
                  sublabel={descriptor.range}
                  values={[
                    ...grades.map((agg) => descriptorTriple(agg, descriptor.key)),
                    descriptorTriple(sf6Data.summary, descriptor.key),
                  ]}
                />
              ))}
              <CountRow label="TOTAL" values={[...gradeTotals, summaryTotal]} bold />
            </tbody>
          </table>

          {/* Supplementary learner movement — intentionally outside the official
              SF6 summary table, which only defines promotion outcomes. */}
          <div className="mt-4">
            <p className="text-[10px] font-bold">
              LEARNER MOVEMENT <span className="font-normal">(not part of the promotion rate)</span>
            </p>
            <table className="w-full border-collapse mt-1 text-[10px] leading-tight">
              <thead>
                <tr className="bg-gray-200 font-semibold">
                  <td className="border border-black px-1.5 py-1 text-left">CATEGORY</td>
                  <td className="border border-black px-1 py-1 text-center">MALE</td>
                  <td className="border border-black px-1 py-1 text-center">FEMALE</td>
                  <td className="border border-black px-1 py-1 text-center">TOTAL</td>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="border border-black px-1.5 py-[3px] text-left">DROPPED</td>
                  <td className="border border-black px-1 py-[3px] text-center">{movement.dropped.male}</td>
                  <td className="border border-black px-1 py-[3px] text-center">{movement.dropped.female}</td>
                  <td className="border border-black px-1 py-[3px] text-center">{movement.dropped.total}</td>
                </tr>
                <tr>
                  <td className="border border-black px-1.5 py-[3px] text-left">TRANSFERRED</td>
                  <td className="border border-black px-1 py-[3px] text-center">{movement.transferred.male}</td>
                  <td className="border border-black px-1 py-[3px] text-center">{movement.transferred.female}</td>
                  <td className="border border-black px-1 py-[3px] text-center">{movement.transferred.total}</td>
                </tr>
              </tbody>
            </table>
            <p className="sf6-note mt-1 text-[8px]">
              Learners with DROPPED/TRANSFERRED enrollment are excluded from the promotion and
              proficiency totals above.
            </p>
          </div>

          <div className="mt-6 grid grid-cols-3 gap-6 text-center text-[10px]">
            <div>
              <p className="mb-10">Prepared and Submitted by:</p>
              <p className="border-t border-gray-600 pt-1 font-semibold">
                {sf6Data.schoolSettings?.schoolHeadName || ""}
              </p>
              <p className="text-[9px]">SCHOOL HEAD</p>
            </div>
            <div>
              <p className="mb-10">Reviewed &amp; Validated by:</p>
              <p className="border-t border-gray-600 pt-1">&nbsp;</p>
              <p className="text-[9px]">DIVISION REPRESENTATIVE</p>
            </div>
            <div>
              <p className="mb-10">Noted by:</p>
              <p className="border-t border-gray-600 pt-1">&nbsp;</p>
              <p className="text-[9px]">SCHOOLS DIVISION SUPERINTENDENT</p>
            </div>
          </div>

          <div className="mt-4 text-[8px] leading-snug">
            <p className="font-semibold">GUIDELINES:</p>
            <p>
              1. After receiving and validating the Report for Promotion submitted by the class adviser, the School
              Head shall compute the grade level total and school total.
            </p>
            <p>
              2. This report together with the copy of Report for Promotion submitted by the class adviser shall be
              forwarded to the Division Office by the end of the school year.
            </p>
            <p>
              3. The Report on Promotion per grade level is reflected in the End of School Year Report of GESP/GSSP.
            </p>
            <p>4. Protocols of validation &amp; submission is under the discretion of the Schools Division Superintendent.</p>
          </div>
        </div>
      </div>
    </div>
  );
}
