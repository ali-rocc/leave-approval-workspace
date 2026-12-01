import fs from "node:fs";
import path from "node:path";
import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

const AsyncFunction = Object.getPrototypeOf(async function () {})
  .constructor as new (
  ...args: string[]
) => (...values: unknown[]) => Promise<unknown>;

const normalizeCode = fs.readFileSync(
  path.resolve(process.cwd(), "n8n-local/code/normalize-leave-request.js"),
  "utf8",
);
const normalizeExcuseCode = fs.readFileSync(
  path.resolve(process.cwd(), "n8n-local/code/normalize-excuse-request.js"),
  "utf8",
);
const normalizeUnifiedCode = fs.readFileSync(
  path.resolve(process.cwd(), "n8n-local/code/normalize-unified-request.js"),
  "utf8",
);
const prepareCode = fs.readFileSync(
  path.resolve(process.cwd(), "n8n-local/code/prepare-signed-request.js"),
  "utf8",
);
const [sampleRow] = JSON.parse(
  fs.readFileSync(
    path.resolve(
      process.cwd(),
      "n8n-local/fixtures/google-sheets-trigger.sample.json",
    ),
    "utf8",
  ),
) as Array<Record<string, unknown>>;
const [sampleExcuseRow] = JSON.parse(
  fs.readFileSync(
    path.resolve(
      process.cwd(),
      "n8n-local/fixtures/google-sheets-excuse-trigger.sample.json",
    ),
    "utf8",
  ),
) as Array<Record<string, unknown>>;

async function runCode(code: string, rows: Array<Record<string, unknown>>) {
  // Shadow URL to match n8n's restricted task-runner globals. Normalization
  // code must not depend on Node or browser globals that the Code node omits.
  const execute = new AsyncFunction("$input", "URL", code);
  return execute(
    {
      all: () => rows.map((json) => ({ json })),
    },
    undefined,
  ) as Promise<Array<{ json: Record<string, unknown> }>>;
}

describe("n8n normalization code", () => {
  it.each([
    ["Annual Leave", "annual_leave"],
    ["Sick Leave", "sick_leave"],
    ["Emergency Leave", "emergency_leave"],
    ["Scientific Leave", "scientific_leave"],
    ["Maternity Leave", "maternity_leave"],
    ["Unpaid Leave", "unpaid_leave"],
    ["Bereavement Leave", "bereavement_leave"],
    ["Marriage Leave", "marriage_leave"],
  ])(
    "normalizes the %s category to %s before signing",
    async (category, categoryCode) => {
      const categoryHeader = Object.keys(sampleRow ?? {}).find(
        (header) =>
          header.startsWith("Leave Category") ||
          header.startsWith("Leave Type"),
      );
      expect(categoryHeader).toBeDefined();
      const [normalized] = await runCode(normalizeCode, [
        { ...sampleRow, [categoryHeader ?? "Leave Type"]: category },
      ]);
      const [prepared] = await runCode(prepareCode, [normalized?.json ?? {}]);

      expect(
        (normalized?.json.payload as Record<string, unknown>).leaveCategory,
      ).toBe(categoryCode);
      expect(JSON.parse(String(prepared?.json.body))).toMatchObject({
        leaveCategory: categoryCode,
      });
    },
  );

  it("normalizes the bilingual Annual Leave label in the unified workflow", async () => {
    const categoryHeader = Object.keys(sampleRow ?? {}).find(
      (header) =>
        header.startsWith("Leave Category") || header.startsWith("Leave Type"),
    );
    const [normalized] = await runCode(normalizeUnifiedCode, [
      {
        ...sampleRow,
        "Type of Request": "Leave اجازات",
        [categoryHeader ?? "Leave Type"]: "Annual Leave اجازة سنوية",
      },
    ]);

    expect(
      (normalized?.json.payload as Record<string, unknown>).leaveCategory,
    ).toBe("annual_leave");
    expect(normalized?.json.requestKind).toBe("leave");
  });

  it("routes a bilingual Excuse label in the unified workflow", async () => {
    const [normalized] = await runCode(normalizeUnifiedCode, [
      {
        ...sampleExcuseRow,
        "Type of Request": "Excuse استئذانات",
      },
    ]);

    expect(normalized?.json.requestKind).toBe("excuse");
    expect(
      (normalized?.json.payload as Record<string, unknown>).leaveCategory,
    ).toBe("Excuse");
  });

  it("normalizes the supplied Google Sheets event without retaining national ID", async () => {
    const [result] = await runCode(normalizeCode, [sampleRow ?? {}]);
    const payload = result?.json.payload as Record<string, unknown>;

    expect(payload).toMatchObject({
      departmentCode: "laboratory",
      documentUrl: "https://drive.google.com/open?id=synthetic-document-id",
      employeeEmail: "laboratory.alpha@example.test",
      employeeName: "Sample Laboratory Alpha",
      endDate: "2026-07-31",
      leaveCategory: "sick_leave",
      leaveType: "full_day",
      reason: "Synthetic test request",
      source: "google_forms",
      startDate: "2026-07-23",
      submittedAt: "2026-07-22T15:05:51.000Z",
      supervisorEmail: "manager.alpha@example.test",
    });
    expect(JSON.stringify(payload)).not.toContain("National");
    expect(JSON.stringify(payload)).not.toContain("redacted");
  });

  it("accepts the exact bilingual Google Form headers in the restricted n8n sandbox", async () => {
    const [result] = await runCode(normalizeCode, [
      {
        Timestamp: "7/22/2026 18:05:51",
        "Employee's Name الاسم الكامل للموظف": "adam",
        "Employee's Email البريد الاكتروني للموظف": "adam@example.com",
        "National / Iqama No. رقم الهوية الوطنية او الإقامة": "[redacted]",
        "Job Title مسمى الوظيفة": "Dental Lab",
        "Direct Supervisor الرئيس المباشر\nDentist should select 1st Option, Receptionist, administrator or worker should select 2nd Option, Dental Assistant should select 3rd Option الطبيب/ة يختار الخيار الأول، موظف/ة الاستقبال، اداري/ة او العامل يختار الخيار الثاني، مساعد/ة طبيب الأسنان يختار الخيار الثالث":
          "manager@example.com",
        "Leave Type نوع الإجازة": "Sick Leave",
        "Reason to Leave سبب طلب الإجازة": "Synthetic test reason",
        "Leave Start Date تاريخ بداية الإجازة": "7/23/2026",
        "Leave End Date تاريخ نهاية الإجازة": "7/31/2026",
        "Upload your Documents رفع المستندات المطلوبة":
          "https://drive.google.com/open?id=synthetic-document-id",
      },
    ]);
    const payload = result?.json.payload as Record<string, unknown>;

    expect(payload).toMatchObject({
      departmentCode: "laboratory",
      documentUrl: "https://drive.google.com/open?id=synthetic-document-id",
      employeeEmail: "adam@example.com",
      employeeName: "adam",
      leaveCategory: "sick_leave",
      leaveType: "full_day",
      supervisorEmail: "manager@example.com",
    });
    expect(JSON.stringify(payload)).not.toContain("National / Iqama");
  });

  it("generates the same external ID for a retry", async () => {
    const first = await runCode(normalizeCode, [sampleRow ?? {}]);
    const second = await runCode(normalizeCode, [sampleRow ?? {}]);

    expect(
      (first[0]?.json.payload as Record<string, unknown>).externalRequestId,
    ).toBe(
      (second[0]?.json.payload as Record<string, unknown>).externalRequestId,
    );
  });

  it("orders dates by numeric calendar values across month and year boundaries", async () => {
    const startDateHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Leave Start Date"),
    );
    const endDateHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Leave End Date"),
    );
    const [result] = await runCode(normalizeCode, [
      {
        ...sampleRow,
        [startDateHeader ?? "Leave Start Date"]: "12/31/2026",
        [endDateHeader ?? "Leave End Date"]: "1/1/2027",
      },
    ]);

    expect(result?.json.payload).toMatchObject({
      endDate: "2027-01-01",
      startDate: "2026-12-31",
    });
  });

  it("identifies the input item containing a reversed date range", async () => {
    const startDateHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Leave Start Date"),
    );
    const endDateHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Leave End Date"),
    );

    await expect(
      runCode(normalizeCode, [
        sampleRow ?? {},
        {
          ...sampleRow,
          [startDateHeader ?? "Leave Start Date"]: "8/2/2026",
          [endDateHeader ?? "Leave End Date"]: "8/1/2026",
        },
      ]),
    ).rejects.toThrow(
      "Input item 2: Leave End Date must not be before Leave Start Date",
    );
  });

  it("rejects a timed permission without explicit times", async () => {
    await expect(
      runCode(normalizeCode, [
        {
          ...sampleRow,
          "Request Type": "One-Hour Permission - Start of Shift",
        },
      ]),
    ).rejects.toThrow("Timed permissions require Start Time and End Time");
  });

  it("rejects a malformed supervisor email", async () => {
    const supervisorHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Direct Supervisor"),
    );
    expect(supervisorHeader).toBeDefined();
    await expect(
      runCode(normalizeCode, [
        {
          ...sampleRow,
          [supervisorHeader ?? "Direct Supervisor"]: "not-an-email",
        },
      ]),
    ).rejects.toThrow("Direct Supervisor must contain a valid email address");
  });

  it.each([
    [
      "comma-separated Google Forms uploads",
      "https://drive.google.com/open?id=first-file, https://drive.google.com/open?id=second-file",
      "https://drive.google.com/open?id=first-file",
    ],
    [
      "a Google Sheets HYPERLINK value",
      '=HYPERLINK("https://drive.google.com/file/d/sample-file/view?usp=drive_link", "Uploaded file")',
      "https://drive.google.com/file/d/sample-file/view?usp=drive_link",
    ],
    [
      "an array returned by an integration",
      [
        "https://docs.google.com/document/d/first-document/view",
        "https://drive.google.com/open?id=second-file",
      ],
      "https://docs.google.com/document/d/first-document/view",
    ],
  ])(
    "extracts the first safe Drive link from %s",
    async (_label, value, expected) => {
      const documentHeader = Object.keys(sampleRow ?? {}).find((header) =>
        header.startsWith("Document URL"),
      );
      expect(documentHeader).toBeDefined();

      const [result] = await runCode(normalizeCode, [
        {
          ...sampleRow,
          [documentHeader ?? "Document URL"]: value,
        },
      ]);

      expect(result?.json.payload).toMatchObject({ documentUrl: expected });
    },
  );

  it("still rejects a deceptive non-Google document host", async () => {
    const documentHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Document URL"),
    );

    await expect(
      runCode(normalizeCode, [
        {
          ...sampleRow,
          [documentHeader ?? "Document URL"]:
            "[Uploaded file](https://drive.google.com.evil.example/file)",
        },
      ]),
    ).rejects.toThrow("Document URL must be a valid HTTPS Google Drive link");
  });

  it("infers Doctors for roster-wide name variants without rewriting the submitted name", async () => {
    const variants = [
      "Doctor Alpha",
      "Doctor Bravo",
      "Doctor Charlie",
      "Doctor Delta",
      "Doctor Echo",
      "Doctor Foxtrot",
      "Doctor Golf",
      "Doctor Hotel",
    ];
    const employeeNameHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Employee Name"),
    );
    const jobTitleHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Job Title"),
    );

    expect(employeeNameHeader).toBeDefined();
    expect(jobTitleHeader).toBeDefined();

    for (const employeeName of variants) {
      const [result] = await runCode(normalizeCode, [
        {
          ...sampleRow,
          [employeeNameHeader ?? "Employee Name"]: employeeName,
          [jobTitleHeader ?? "Job Title"]: "",
        },
      ]);
      expect(result?.json.payload).toMatchObject({
        departmentCode: "doctors",
        employeeName,
      });
    }
  });

  it("uses a dentist job title before an ambiguous employee first name", async () => {
    const employeeNameHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Employee Name"),
    );
    const jobTitleHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Job Title"),
    );
    const [result] = await runCode(normalizeCode, [
      {
        ...sampleRow,
        [employeeNameHeader ?? "Employee Name"]: "Sample Clinician",
        [jobTitleHeader ?? "Job Title"]: "Dentist",
      },
    ]);

    expect(result?.json.payload).toMatchObject({
      departmentCode: "doctors",
      employeeName: "Sample Clinician",
    });
  });

  it.each([
    ["Accountant", "accounting"],
    ["Inventory", "inventory"],
  ])("maps the %s roster role to %s", async (jobTitle, departmentCode) => {
    const employeeNameHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Employee Name"),
    );
    const jobTitleHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Job Title"),
    );
    const [result] = await runCode(normalizeCode, [
      {
        ...sampleRow,
        [employeeNameHeader ?? "Employee Name"]: `Sample ${jobTitle}`,
        [jobTitleHeader ?? "Job Title"]: jobTitle,
      },
    ]);

    expect(result?.json.payload).toMatchObject({
      departmentCode,
      employeeName: `Sample ${jobTitle}`,
    });
  });

  it("does not infer the removed Administration department", async () => {
    const employeeNameHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Employee Name"),
    );
    const jobTitleHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Job Title"),
    );

    await expect(
      runCode(normalizeCode, [
        {
          ...sampleRow,
          [employeeNameHeader ?? "Employee Name"]: "Sample Manager",
          [jobTitleHeader ?? "Job Title"]: "Manager",
        },
      ]),
    ).rejects.toThrow("Unable to resolve a department for Sample Manager");
  });

  it("does not infer an ambiguous titled first name", async () => {
    const employeeNameHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Employee Name"),
    );
    const jobTitleHeader = Object.keys(sampleRow ?? {}).find((header) =>
      header.startsWith("Job Title"),
    );
    const ambiguousName = "Dr Sample";
    await expect(
      runCode(normalizeCode, [
        {
          ...sampleRow,
          [employeeNameHeader ?? "Employee Name"]: ambiguousName,
          [jobTitleHeader ?? "Job Title"]: "",
        },
      ]),
    ).rejects.toThrow(`Unable to resolve a department for ${ambiguousName}`);
  });
});

describe("n8n signing preparation", () => {
  it("prepares the exact timestamp and serialized payload for the native Crypto node", async () => {
    const secret = "test-secret-with-at-least-thirty-two-characters";
    const [result] = await runCode(prepareCode, [
      { payload: { example: true } },
    ]);
    const body = String(result?.json.body);
    const timestamp = String(result?.json.signatureTimestamp);
    const expected = `sha256=${createHmac("sha256", secret)
      .update(String(result?.json.signatureInput), "utf8")
      .digest("hex")}`;

    expect(result?.json.signatureInput).toBe(`${timestamp}.${body}`);
    expect(body).toBe('{"example":true}');
    expect(expected).toMatch(/^sha256=[a-f0-9]{64}$/);
  });
});

describe("n8n excuse normalization code", () => {
  it("normalizes the exact English Excuse Request Form headers", async () => {
    const [result] = await runCode(normalizeExcuseCode, [
      sampleExcuseRow ?? {},
    ]);
    const payload = result?.json.payload as Record<string, unknown>;

    expect(payload).toMatchObject({
      departmentCode: "reception",
      employeeEmail: "reception.alpha@example.test",
      employeeName: "Sample Reception Alpha",
      endDate: "2026-07-26",
      endTime: "16:00",
      leaveCategory: "Excuse",
      leaveType: "excuse_120_minutes",
      notes: "Job title: Receptionist",
      reason: "Synthetic record retrieval",
      replacementAvailability: "no",
      requestKind: "excuse",
      source: "google_forms_excuse",
      startDate: "2026-07-26",
      startTime: "14:00",
      submittedAt: "2026-07-26T13:05:28.000Z",
    });
    expect(payload.externalRequestId).toMatch(
      /^google-forms-excuse:[a-f0-9]{32}$/,
    );
    expect(payload).not.toHaveProperty("supervisorEmail");
  });

  it("maps the bilingual job-title field to department manager routing", async () => {
    const [result] = await runCode(normalizeExcuseCode, [
      {
        Timestamp: "8/1/2026 18:21:35",
        "Name :": "Sample Doctor Alpha",
        "Email Address :": "doctor.alpha@example.test",
        "Reason for Excuse Permission :": "Synthetic test",
        "Excuse hours :": "1 hour",
        "Excuse Date :": "8/1/2026",
        "Time Out :": "1:00:00 PM",
        "Time In : ": "2:00:00 PM",
        "Availability of a replacement employee :": "No",
        "Job title مسمى الوظيفي": "Doctor",
      },
    ]);

    expect(result?.json.payload).toMatchObject({
      departmentCode: "doctors",
      endDate: "2026-08-01",
      endTime: "14:00",
      leaveType: "excuse_60_minutes",
      notes: "Job title: Doctor",
      startDate: "2026-08-01",
      startTime: "13:00",
      submittedAt: "2026-08-01T15:21:35.000Z",
    });
  });

  it("accepts a Google Forms file-upload link and rejects unsafe hosts", async () => {
    const uploadHeader = "Upload your Documents رفع المستندات المطلوبة";
    const [result] = await runCode(normalizeExcuseCode, [
      {
        ...sampleExcuseRow,
        [uploadHeader]:
          "https://drive.google.com/file/d/synthetic-excuse/view, https://docs.google.com/document/d/another-file",
      },
    ]);

    expect(result?.json.payload).toMatchObject({
      documentUrl: "https://drive.google.com/file/d/synthetic-excuse/view",
    });
    const [objectResult] = await runCode(normalizeExcuseCode, [
      {
        ...sampleExcuseRow,
        [uploadHeader]: [
          {
            webViewLink:
              "https://drive.google.com/file/d/synthetic-excuse-object/view",
          },
        ],
      },
    ]);
    expect(objectResult?.json.payload).toMatchObject({
      documentUrl:
        "https://drive.google.com/file/d/synthetic-excuse-object/view",
    });
    await expect(
      runCode(normalizeExcuseCode, [
        {
          ...sampleExcuseRow,
          [uploadHeader]: "https://drive.google.com.evil.example/file",
        },
      ]),
    ).rejects.toThrow(
      "Supporting document must be a valid HTTPS Google Drive link",
    );
  });

  it("rejects a populated job title that has no safe department mapping", async () => {
    await expect(
      runCode(normalizeExcuseCode, [
        {
          ...sampleExcuseRow,
          "Job title مسمى الوظيفي": "Unsupported Role",
        },
      ]),
    ).rejects.toThrow("Unable to resolve a department from Job title");
  });

  it.each([
    ["30 minute", "2:30:00 PM", "excuse_30_minutes", "14:30"],
    ["1 hour", "3:00:00 PM", "excuse_60_minutes", "15:00"],
    ["1 hour & 30 minutes", "3:30:00 PM", "excuse_90_minutes", "15:30"],
    ["2 hours", "4:00:00 PM", "excuse_120_minutes", "16:00"],
  ])(
    "maps %s and verifies its exact clock duration",
    async (duration, timeIn, leaveType, expectedTime) => {
      const [result] = await runCode(normalizeExcuseCode, [
        {
          ...sampleExcuseRow,
          "Excuse hours :": duration,
          "Time In : ": timeIn,
        },
      ]);

      expect(result?.json.payload).toMatchObject({
        endTime: expectedTime,
        leaveType,
      });
    },
  );

  it("accepts 24-hour Google Sheets times and preserves a custom replacement detail", async () => {
    const [result] = await runCode(normalizeExcuseCode, [
      {
        ...sampleExcuseRow,
        "Availability of a replacement employee :":
          "Other: Sample Replacement Alpha",
        "Time In : ": "16:00:00",
        "Time Out :": "14:00:00",
      },
    ]);

    expect(result?.json.payload).toMatchObject({
      endTime: "16:00",
      replacementAvailability: "other",
      replacementDetails: "Sample Replacement Alpha",
      startTime: "14:00",
    });
  });

  it("passes through an optional selected supervisor email", async () => {
    const [result] = await runCode(normalizeExcuseCode, [
      {
        ...sampleExcuseRow,
        "Direct Supervisor Email :": "MANAGER.ALPHA@EXAMPLE.TEST",
      },
    ]);

    expect(result?.json.payload).toMatchObject({
      supervisorEmail: "manager.alpha@example.test",
    });
  });

  it("rejects a duration that disagrees with Time Out and Time In", async () => {
    await expect(
      runCode(normalizeExcuseCode, [
        {
          ...sampleExcuseRow,
          "Excuse hours :": "1 hour",
        },
      ]),
    ).rejects.toThrow(
      "Excuse hours says 60 minutes, but Time Out and Time In span 120 minutes",
    );
  });

  it("rejects an end time that is not later on the same day", async () => {
    await expect(
      runCode(normalizeExcuseCode, [
        {
          ...sampleExcuseRow,
          "Time In : ": "1:45 PM",
        },
      ]),
    ).rejects.toThrow("Time In must be after Time Out on the same day");
  });

  it("requires a custom value when replacement availability is Other", async () => {
    await expect(
      runCode(normalizeExcuseCode, [
        {
          ...sampleExcuseRow,
          "Availability of a replacement employee :": "Other",
        },
      ]),
    ).rejects.toThrow("Other must include the entered detail");
  });

  it("generates the same external ID for an exact trigger replay", async () => {
    const first = await runCode(normalizeExcuseCode, [sampleExcuseRow ?? {}]);
    const second = await runCode(normalizeExcuseCode, [sampleExcuseRow ?? {}]);

    expect(
      (first[0]?.json.payload as Record<string, unknown>).externalRequestId,
    ).toBe(
      (second[0]?.json.payload as Record<string, unknown>).externalRequestId,
    );
  });
});

describe("generated n8n workflow", () => {
  it.each([
    "leave-requests-google-sheets.json",
    "excuse-requests-google-sheets.json",
  ])("does not retain sensitive execution payloads in %s", (fileName) => {
    const workflow = JSON.parse(
      fs.readFileSync(
        path.resolve(process.cwd(), "n8n-local/workflows", fileName),
        "utf8",
      ),
    ) as {
      settings: {
        saveDataErrorExecution?: string;
        saveDataSuccessExecution?: string;
      };
    };

    expect(workflow.settings).toMatchObject({
      saveDataErrorExecution: "none",
      saveDataSuccessExecution: "none",
    });
  });

  it("uses no imports in Code nodes and delegates HMAC to the native Crypto node", () => {
    const workflow = JSON.parse(
      fs.readFileSync(
        path.resolve(
          process.cwd(),
          "n8n-local/workflows/leave-requests-google-sheets.json",
        ),
        "utf8",
      ),
    ) as {
      nodes: Array<{
        name: string;
        type: string;
        typeVersion: number;
        parameters: Record<string, unknown>;
      }>;
    };
    const codeNodes = workflow.nodes.filter(
      (node) => node.type === "n8n-nodes-base.code",
    );
    const cryptoNode = workflow.nodes.find(
      (node) => node.name === "HMAC SHA-256",
    );

    for (const node of codeNodes) {
      expect(String(node.parameters.jsCode)).not.toMatch(
        /\brequire\s*\(|\bimport\s/,
      );
    }
    expect(cryptoNode).toMatchObject({
      type: "n8n-nodes-base.crypto",
      typeVersion: 2,
      parameters: {
        action: "hmac",
        type: "SHA256",
        dataPropertyName: "signatureHex",
      },
    });
    expect(JSON.stringify(workflow)).not.toContain("$env");
  });

  it("builds a separate signed Excuse Request Form workflow", () => {
    const workflow = JSON.parse(
      fs.readFileSync(
        path.resolve(
          process.cwd(),
          "n8n-local/workflows/excuse-requests-google-sheets.json",
        ),
        "utf8",
      ),
    ) as {
      nodes: Array<{
        name: string;
        parameters: Record<string, unknown>;
        type: string;
        typeVersion: number;
      }>;
    };
    const httpNode = workflow.nodes.find(
      (node) => node.name === "POST Excuse Request",
    );
    const cryptoNode = workflow.nodes.find(
      (node) => node.name === "HMAC SHA-256",
    );
    const codeNodes = workflow.nodes.filter(
      (node) => node.type === "n8n-nodes-base.code",
    );

    expect(httpNode?.parameters.url).toBe(
      "https://leave-workspace.example.com/api/v1/excuse-requests",
    );
    expect(cryptoNode).toMatchObject({
      parameters: {
        action: "hmac",
        dataPropertyName: "signatureHex",
        type: "SHA256",
      },
      type: "n8n-nodes-base.crypto",
      typeVersion: 2,
    });
    for (const node of codeNodes) {
      expect(String(node.parameters.jsCode)).not.toMatch(
        /\brequire\s*\(|\bimport\s/,
      );
    }
    expect(JSON.stringify(workflow)).not.toContain("$env");
  });
});
