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
