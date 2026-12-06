# Data analysis

Python scripts that profile the client's legacy spreadsheets (sprint 1 tasks
S1-10, S1-11, and S1-12) and, later, prepare the churn-model features.

## Setup

```bash
cd analysis
python3 -m venv .venv
source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

## Where files go

| Folder              | Content                                                                    | In Git? |
| ------------------- | -------------------------------------------------------------------------- | ------- |
| `analysis/data/`    | The client's original files and anything downloaded or generated from them | No      |
| `analysis/reports/` | Markdown reports produced by the scripts                                   | Yes     |
| `analysis/*.py`     | The scripts (kebab-case names, code in English)                            | Yes     |

Copy the original files into `analysis/data/` exactly as the client sent them.
Do not convert them or fix them by hand: cleaning the data is part of the work.
They stay out of Git because they contain personal data of the client's
contacts (PRD §7.5).

Scripts that call the ERP read `ERP_API_URL` and `ERP_API_KEY` from the API's
`.env` file. Never write the key in a script.

Run `pnpm format` from the repository root before committing, so Prettier
formats the Markdown reports.

## Customer diagnosis

Place `Clientes - Comercial.xlsx` in `analysis/data/` and configure the ERP
variables described above. From the repository root, run:

```bash
analysis/.venv/bin/python analysis/match-customers.py
```

Use `analysis/data/customer-mapping.csv` to trace each source row to its ERP
code. Review name-only candidates before using them in sprint two. The report
in `analysis/reports/customers-match.md` counts all three groups and identifies
duplicate rows by their original Excel row numbers.

The S1-12 task description estimated 135 customer rows. The workbook supplied
for that diagnosis contained 129 customer rows, including duplicates. Its last
row is a `TOTAL` footer with neither a legal name nor a CNPJ, which the script
skips.

## Receivables diagnosis

Place `titulos.csv` in `analysis/data/` and set `ERP_API_URL` (the API address
without a path, such as `https://host`) and `ERP_API_KEY` in the repository's
`.env`. Nonlocal ERP addresses must use HTTPS; HTTP is accepted only for a local
test server. From the repository root, run:

```bash
analysis/.venv/bin/python -I analysis/profile-receivables.py
# Windows: analysis\.venv\Scripts\python.exe -I analysis\profile-receivables.py
pnpm exec prettier --write analysis/reports/receivables-profile.md
```

The script downloads every title from `GET /v1/titulos` into
`analysis/data/erp-receivables.json` and writes
`analysis/reports/receivables-profile.md`. The report counts the file's
problems by type with example lines, compares the October 2026 titles with the
ERP by number and value, and sums the installments emitted before 2026-10-01
that have no payment date. A run that fails while reading the file, the
settings, or the ERP leaves the previous outputs untouched and never prints the
key.

Run the tests with the same interpreter:

```bash
analysis/.venv/bin/python -I analysis/test-profile-receivables.py
analysis/.venv/bin/python -I analysis/test-profile-receivables-cli.py
```

## Orders diagnosis

Place `Pedidos 2025-2026 - Comercial.xlsx` in `analysis/data/`. The script needs
no ERP settings. From the repository root, run:

```bash
analysis/.venv/bin/python -I analysis/profile-orders.py
# Windows: analysis\.venv\Scripts\python.exe -I analysis\profile-orders.py
pnpm exec prettier --write analysis/reports/orders-profile.md
```

The script reads the `Pedidos` sheet and writes
`analysis/reports/orders-profile.md` without changing the workbook. Before
comparing lines for items entered twice, it treats seller spellings that share an
order number as one person, completes a name-only customer from the same order
and completes a missing product code from the description. It leaves a value
unresolved when there are two candidates. Lines with a product code are compared
by the code, whatever the description spelling. The report holds counts, row
numbers, quantity review limits per unit and recognized status spellings.

Run the tests with the same interpreter:

```bash
analysis/.venv/bin/python -I analysis/test-profile-orders.py
```

## Churn risk model (S2-12 and S3-01)

Place `Pedidos 2025-2026 - Comercial.xlsx`, `Clientes - Comercial.xlsx`, and
`titulos.csv` in `analysis/data/`. If available, place the customer mapping
from the customer diagnosis in the same directory. Training uses only mappings
confirmed by a CNPJ match. It reports orders with unresolved customers, ambiguous
order identities, and unrecognized customer statuses as aggregate counts.

From the repository root, run the exploratory analysis and the test suites:

```powershell
analysis/.venv/Scripts/python.exe -I analysis/churn/train.py --billing-date-source title-issue
analysis/.venv/Scripts/python.exe -I analysis/churn/test-build-features.py
analysis/.venv/Scripts/python.exe -I analysis/churn/test-train-score.py
```

Use `analysis/.venv/bin/python` on Unix. Training writes the aggregate Markdown
report to `analysis/reports/churn-model.md`. In `title-issue` mode the billing
date is the common issue date of eligible installments with the same order
number and customer code, from zero to three days after the order date. Orders
with missing or ambiguous dates are reported and excluded. The default
`order-date` mode can be used for comparison with the order workbook date; it
cannot be combined with `--billing-dates-verified`.
For mixed rows without an exact CNPJ-verified mapping, a unique full legal name in the
customer workbook must agree with the direct code on another line of the same
order. The matching eligible titles must also agree on the issue date and sum
to the full order total.

Run a comparison ending before the last available billing date with
`--explore-through YYYY-MM-DD`, for example:

```powershell
analysis/.venv/Scripts/python.exe -I analysis/churn/train.py --billing-date-source title-issue --explore-through 2026-09-28
```

This option writes an exploratory report and withholds private model and score
artifacts. The report displays the selected window and the full-file source counts.

The high band is a weekly list: the K customers with the highest scores
(`--high-list-size`, 10 by default, a provisional example until the client
confirms the size), with ties broken by customer code; the next K are medium and
the rest low. `--high-list-scope seller` gives K customers to each current
seller instead of one list for the company. Customers already 90 or more days
without a billed order are lost, stay out of the list, and are counted apart.

The evaluation uses four to six monthly windows. Each window trains on weekly
snapshots whose 90-day label horizon ends before it starts and tests the next
90 days. At the same K it compares the model with the K customers longest
without a billed order and with the strict 60-day rule: lost customers warned
at least 30 days ahead inside their inactivity spell, the median lead, correct
flags, and alerts per week. The windows overlap; the totals count each event
once. The model wins only by the margin fixed before the real run: at least 3
more lost customers warned than the days rule over all windows, without losing
in more than half of them. Otherwise the result is a tie and the S3-02 list uses
the days rule. The report also compares 90 and 120 days for construction
companies using the current segment as an approximation. The title coverage ends at the latest issue or payment
date in `titulos.csv`. The pinned `numpy` also serves `clean-history.py`; run
its tests if the environment is rebuilt.

### Clean S2-10 history

`--history-dir analysis/data/history` reads the current generation prepared by
`clean-history.py` instead of the spreadsheets: `current.json`, the generation's
CSV files, and the ERP snapshot named in its manifest, copied into the ignored
data folder. The digests in the manifest must match. Cancelled orders leave the
history, an order's revenue is the sum of its items, and the billing date
follows the title rule above. The snapshot gives the current seller but no
segment or status, so the construction sensitivity is non-evaluable there.
Customers whose history may miss an order are left out of the evaluation and
counted: a billed order without an eligible title dated at least three days
before the cutoff, or a title whose order is absent. The issue list's pending
lines do not name a customer, so the report counts them in aggregate.

```powershell
analysis/.venv/Scripts/python.exe -I analysis/churn/train.py --history-dir analysis/data/history
```

### Synthetic history

`analysis/churn/synthetic-history.py` builds a deterministic history with no
real person: 200 customers (`SYN-0001`), 24 months of orders and titles, and a
known profile for each customer (stable, gradual decline, sudden stop,
construction company with pauses of 60 to 85 days, returner, new). Its
parameters were fixed before the first evaluation. `test-synthetic-history.py`
runs the acceptance on five seeds and a negative control without any decline
signal. It shows that the model learns the signals placed in the data; the
acceptance for DistriLux still comes from the real history.

```powershell
analysis/.venv/Scripts/python.exe -I analysis/churn/test-synthetic-history.py
analysis/.venv/Scripts/python.exe -I analysis/churn/synthetic-history.py --seed 11 --output <folder>
```

Once the source owner confirms historical billing coverage and the observation
cutoff and the reported gaps in billed-order history are resolved, run verified
training and scoring with that cutoff in ISO format:

```powershell
analysis/.venv/Scripts/python.exe -I analysis/churn/train.py --billing-date-source title-issue --billing-dates-verified --orders-observed-through YYYY-MM-DD
analysis/.venv/Scripts/python.exe -I analysis/churn/score.py --computed-on YYYY-MM-DD --high-list-size 10
```

Review the validation verdict in the report before handing off scores. Verified
training with a usable validation cohort saves `analysis/data/churn/churn-model.joblib`.
Scoring reuses the model's date source and cutoff. Scoring requires the same source files and
optional customer mapping used to train the model. The calculation date
(`--computed-on`, today by default) is separate from the model's cutoff and can
be at most 35 days after it; an older model must be retrained.

The CSV at `analysis/data/churn/churn-scores.csv` contains
`customer_code,band,reason,reason_text,computed_on`. It has no seller: the
S3-02 list joins the current seller by `customer_code` (ADR-0004 and RN-08).
It emits one row per confirmed active
customer who has a prior billed order, except customers already 90 or more days
without a billed order: RN-18 counts them as lost, so they leave the CSV and the
training report counts them (ADR-0020). The status values `Ativo` and `ok`
both qualify as active. The band values are `high`, `medium`, and `low`.
`reason` is a fixed code (`days_without_order`, `no_recent_order`,
`gap_above_usual`, `interval_growing`, `spend_drop`, `order_count_drop`,
`overdue_titles`, `overdue_growing`) and `reason_text` says it in Brazilian
Portuguese for the screen.

Keep the workbooks, local model, and scores in the ignored data directory. Use
only the model created by the local training command. Share the aggregate report
when reporting validation results.
