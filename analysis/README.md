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

## Churn risk model (S2-12)

Place `Pedidos 2025-2026 - Comercial.xlsx`, `Clientes - Comercial.xlsx`, and
`titulos.csv` in `analysis/data/`. If available, place the customer mapping
from the customer diagnosis in the same directory. Training uses only mappings
confirmed by a CNPJ match. It reports orders with unresolved customers, ambiguous
order identities, and unrecognized customer statuses as aggregate counts.

From the repository root, run the exploratory analysis and the test suites:

```powershell
analysis/.venv/Scripts/python.exe -I analysis/churn/train.py
analysis/.venv/Scripts/python.exe -I analysis/churn/test-build-features.py
analysis/.venv/Scripts/python.exe -I analysis/churn/test-train-score.py
```

Use `analysis/.venv/bin/python` on Unix. Training writes the aggregate Markdown
report to `analysis/reports/churn-model.md`. By default, it uses the order date
as an exploratory proxy and treats the latest usable order date as the end of
that analysis. The report gives the model and the strict 60-day rule the same
validation cohort and 30-day warning lead. It shows the baseline with a shorter
lead in a separate row.

Once the source owner confirms the billing date, historical availability of the
billed status, and the observation cutoff, run verified training and scoring
using that cutoff in ISO format:

```powershell
analysis/.venv/Scripts/python.exe -I analysis/churn/train.py --billing-dates-verified --orders-observed-through YYYY-MM-DD
analysis/.venv/Scripts/python.exe -I analysis/churn/score.py --scored-on YYYY-MM-DD
```

Review the validation verdict in the report before handing off scores. With a
usable verified run, training saves `analysis/data/churn/churn-model.joblib`.
Scoring uses the same verified order inputs and cutoff and writes
`analysis/data/churn/churn-scores.csv` with
`customerCode,band,mainReason,scoredOn`. It emits one row per confirmed active
customer who has a prior billed order. The band values are `high`, `medium`, and
`low`, and the reason is in Brazilian Portuguese.

Keep the workbooks, local model, and scores in the ignored data directory. Use
only the model created by the local training command. Share the aggregate report
when reporting validation results.
