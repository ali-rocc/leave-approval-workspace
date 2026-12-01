# Director calendar workspace

The home page is an English, LTR operations calendar inspired by the clarity and fast controls of
modern scheduling products such as Cal.com. It is original project code and does not embed or copy
the Cal.com application.

## Daily use

- Use the arrow buttons to move between months and **Today** to return to the current month.
- The department coverage strip shows how many are away and available in every team. Each populated
  day also shows small department/count badges before the individual requests.
- Filter by department or leave category, or search for an employee.
- Select a colored leave card to view its category, department, dates, duration, time, and status.
- Doctor requests are placed only on the doctor's rostered attendance dates. The card and detail
  drawer show the clinic assignment, specialty, matched form name, and schedule trace.
- A dashed card is pending. Approved cards have a solid border. Rejected and cancelled cards are
  muted.
- The card background/dot uses the leave-category color. Its left rail uses the department color,
  so the director can read both the reason and the affected clinical team at a glance.
- Red day indicators and the **Capacity watch** panel identify limits that have been reached.
- The right panel shows the next five requests in the loaded calendar range.

## Director settings

Open **Settings** or **Limits** in the sidebar. Changes are stored in Supabase and apply immediately.

- **General:** clinic display name, first day of the week (Saturday by default), Friday highlighting, whether pending
  requests count toward coverage limits, and compact event density.
- **Leave categories:** display name, calendar color, maximum people away per day, maximum suggested
  request length, and active state.
- **Doctor schedules:** English form/calendar name, specialty, weekly attendance days, clinic
  numbers, printed time labels, and weekly or every-other-week frequency. Every-other-week entries
  use an editable attendance-week anchor so the director controls which week is active.
- **Department limits:** department color, editable team size, warning threshold, and maximum number
  away per day. Dental assistants currently use the Nursing department mapping and color.

Limits are planning guardrails. They surface warnings but do not automatically reject requests,
which is important for sick and emergency leave. Approval enforcement can be added with the Phase 5
authenticated HR workflow.

The supplied image did not state which alternating week was active. Imported alternating entries
therefore start with the week containing **July 5, 2026** as an attendance week and clearly expose
that anchor in Settings. Change it before operational use if the opposite week is correct. The
printed `5-10` and `3:30-8` ranges for the first synthetic doctor are retained as labels because the source did not
state AM/PM.

If a Doctors form response does not match the English roster, the request remains visible on every
requested date and its detail drawer displays **No roster match**. This safe fallback prevents an
unrecognized name from silently disappearing.

## Network development access

`npm run dev` listens on the local network. Open `http://<computer-ip>:3000` from another device.
The Next.js development allowlist is generated from the computer hostname and active local IPv4
addresses when the server starts. Restart `npm run dev` after changing networks so the new address
is included and interactive controls such as Settings can hydrate correctly.

## Privacy boundary

The calendar API returns employee name, department, category, dates/times, and status. It does not
return email addresses, reasons, notes, or document links. Director authentication is still required
before deploying the settings API beyond a trusted local/internal environment.
