import data from "./example.data.json" with { type: "json" };
import type { Rec } from "./records.ts";
import { emptyTable, newRow, PRESETS, setRec, type Table } from "./table.ts";

/**
 * The table the page starts with: five papers published open access under CC BY 4.0 (the licence is
 * checked by scripts/gen-matrix-example.ts), their abstracts unchanged apart from markup, and notes we
 * wrote from those abstracts and checked against them. EXAMPLE_CREDITS is the credit line for each.
 */
const NOTES: Record<string, Record<string, string>> = {
  "10.3390/nursrep14020078": {
    Purpose:
      "Describe nursing students' satisfaction and self-confidence with clinical simulation in family and community nursing.",
    Method:
      "Cross-sectional descriptive study with a validated instrument, University of Jaén, Spain, 2023/2024.",
    Sample: "96 students in scenario 1, 97 in scenario 2.",
    Findings:
      "Scenario 1: satisfaction 4.38 and self-confidence 4.44 out of 5. Scenario 2 slightly higher, not significantly. More preparation time went with higher scores.",
    Limitations: "Not stated in the abstract.",
  },
  "10.3390/nursrep15050138": {
    Purpose:
      "Test whether simulation training lifts nursing students' satisfaction and self-confidence, and how simulation design and teaching practices relate to both.",
    Method:
      "Cross-sectional correlational study; questionnaire (SSSCL, SDS, EPQ); Pearson correlation and multiple regression.",
    Sample: "151 third-semester nursing students in Morocco.",
    Findings:
      "High satisfaction (4.41) and self-confidence (4.50), correlated at r = 0.579. Varied learning methods and clear objectives predicted satisfaction; active learning and feedback predicted self-confidence.",
    Limitations: "Not stated in the abstract.",
    Notes:
      "Compare with Cho (2023): both link simulation design and teaching practices to satisfaction and self-confidence.",
  },
  "10.3390/nursrep15010001": {
    Purpose:
      "Measure debilitating and facilitating anxiety in nursing simulation; no tested instrument existed.",
    Method: "Quantitative repeated-measures design with the Achievement Anxiety Test, revised.",
    Sample: "90 pre-licensure junior nursing students.",
    Findings:
      "The revised test showed preliminary validity and reliability. Only debilitating anxiety predicted pre-simulation state anxiety; baseline anxiety raised debilitating anxiety in simulation.",
    Limitations: "Not stated in the abstract.",
  },
  "10.3390/nursrep14020074": {
    Purpose:
      "Judge, from students' view, a new hybrid clinical training (time-lapse case study plus high-fidelity simulation) built after COVID-19 limits on placements.",
    Method: "Questionnaire with open items, analysed by quantitative text mining.",
    Sample: "159 second-year nursing students in a Basic Nursing Practice II course.",
    Findings:
      'Students learned more about daily changes in patient care and felt more competent after simulated patient interactions. They found it hard to deal with patients accompanied by "secular changes" and found remote group work hard.',
    Limitations: "Not stated in the abstract.",
  },
  "10.3390/healthcare11081060": {
    Purpose:
      "Examine how satisfaction and self-confidence (SCLS) relate to simulation design (SDS) and educational practices (EPSS), and what drives SCLS.",
    Method: "Online survey after a simulation course; correlation and regression.",
    Sample:
      "71 fourth-year nursing students in a medical-surgical nursing simulation course, Korea.",
    Findings:
      "SCLS correlated with SDS (r = 0.74) and EPSS (r = 0.75). Together they explained 58.7% of the variance in SCLS.",
    Limitations: "Not stated in the abstract.",
    Notes: "The smallest sample of the five.",
  },
};

type Item = Rec & { license: string; issuedDate: string };
const items = data as unknown as Item[];

export function exampleTable(today: string): Table {
  const t = emptyTable("general");
  for (const it of items) {
    const row = newRow(it.title);
    setRec(row, it, today, false);
    row.abstractFrom = it.source;
    for (const c of t.cols) {
      const v = NOTES[it.doi]?.[c.name];
      if (v) row.notes[c.id] = v;
    }
    t.rows.push(row);
  }
  t.example = true;
  return t;
}

export const EXAMPLE_PRESET = PRESETS.general.cols;

/** Authors, title, journal, year and DOI, for the credit list under the tool. */
export const EXAMPLE_CREDITS = items.map((it) => ({
  doi: it.doi,
  authors: it.authors.map((a) => `${a.given} ${a.family}`.trim()).join(", "),
  title: it.title,
  journal: `${it.container} ${it.volume}${it.issue ? `(${it.issue})` : ""}, ${it.pages}`,
  year: it.year,
}));
