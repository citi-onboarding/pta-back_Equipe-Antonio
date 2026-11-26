"""Acceptance examples for the customer mapping used in sprint two."""

from pathlib import Path
import runpy
import unittest


SCRIPT = Path(__file__).with_name("match-customers.py")


class CustomerMappingTests(unittest.TestCase):
    def diagnose(self, rows, customers):
        self.assertTrue(SCRIPT.is_file(), "Customer diagnosis script is missing")
        return runpy.run_path(str(SCRIPT))["diagnose_customers"](rows, customers)

    def analyze(self, rows, customers):
        mapping, _ = runpy.run_path(str(SCRIPT))["analyze_rows"](rows, customers)
        return mapping

    def test_formatted_cnpj_matches_the_official_code(self):
        mapping, _ = self.diagnose(
            [(4, "Old name", "01.234.567/0001-90")],
            [("ERP-7", "New name", "01234567000190")],
        )
        self.assertEqual(mapping, [(4, "cnpj_match", "ERP-7")])

    def test_numeric_cnpj_recovers_the_leading_zero(self):
        for value in (1234567000190, 1234567000190.0):
            with self.subTest(value=value):
                mapping, _ = self.diagnose(
                    [(4, "Old name", value)],
                    [("ERP-7", "New name", "01234567000190")],
                )
                self.assertEqual(mapping, [(4, "cnpj_match", "ERP-7")])

    def test_short_text_cnpj_is_invalid_and_falls_back_to_the_name(self):
        mapping = self.analyze(
            [(4, "North", "1234567000190"), (5, "West", "123")],
            [("A", "North", "01234567000190")],
        )
        self.assertEqual(mapping, [
            (4, "name_review", "A", "Invalid CNPJ"),
            (5, "unmatched", None, "Invalid CNPJ"),
        ])

    def test_boolean_cnpj_is_not_padded(self):
        mapping = self.analyze(
            [(4, "West", True)], [("A", "North", "00000000000001")]
        )
        self.assertEqual(mapping, [(4, "unmatched", None, "No ERP candidate")])

    def test_abbreviation_and_accents_yield_a_name_candidate(self):
        mapping, _ = self.diagnose(
            [(4, " Const.  Maracatu ", "")],
            [("ERP-1", "CONSTRUTORA MARACATÚ", "12345678000190")],
        )
        self.assertEqual(mapping, [(4, "name_review", "ERP-1")])

    def test_trailing_company_suffixes_and_punctuation_are_ignored(self):
        for legacy in (
            "Construtora Silva Ltda.", "Construtora Silva S.A.", "Construtora Silva S/A",
            "Construtora Silva SA", "Construtora Silva EIRELI", "Construtora Silva - ME",
            "Construtora Silva EPP", "Construtora Silva Ltda - ME", "Const. Silva Ltda.",
        ):
            with self.subTest(legacy=legacy):
                mapping, _ = self.diagnose(
                    [(4, legacy, "")], [("ERP-2", "CONSTRUTORA SILVA", "12345678000190")]
                )
                self.assertEqual(mapping, [(4, "name_review", "ERP-2")])

    def test_company_suffix_words_inside_a_name_are_kept(self):
        mapping, _ = self.diagnose(
            [(4, "Comercial Me Norte", "")],
            [("ERP-3", "COMERCIAL NORTE", "12345678000190")],
        )
        self.assertEqual(mapping, [(4, "unmatched", None)])

    def test_homonyms_conflicts_and_unknown_names_remain_unassigned(self):
        mapping, _ = self.diagnose(
            [(4, "North", ""), (5, "South", "33333333000133"), (6, "West", "")],
            [
                ("A", "North", "11111111000111"),
                ("B", "North", "22222222000122"),
                ("C", "South", "44444444000144"),
            ],
        )
        self.assertEqual(mapping, [(row, "unmatched", None) for row in (4, 5, 6)])

    def test_duplicates_preserve_rows_and_reference_the_source_lines(self):
        mapping, duplicates = self.diagnose(
            [
                (4, "North", "11.111.111/0001-11"),
                (5, "Previous name", "11111111000111"),
                (6, "NORTH", ""),
            ],
            [("A", "North", "11111111000111")],
        )
        self.assertEqual(mapping, [
            (4, "cnpj_match", "A"), (5, "cnpj_match", "A"), (6, "name_review", "A")
        ])
        self.assertCountEqual(duplicates, [("cnpj", (4, 5)), ("name", (4, 6))])


if __name__ == "__main__":
    unittest.main()
