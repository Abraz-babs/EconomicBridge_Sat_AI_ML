"""NAIC engagement pack, refreshed December 2026 — two PDFs on the company letterhead:

  1. NAIC_Introduction_Letter_<Mon><YYYY>.pdf — formal letter to the MD/CEO:
     a briefing, a joint validation over a state and season NAIC chooses, and
     the Corporation's own workspace on the platform.
  2. EconomicBridge_Insurance_Brief_<Mon><YYYY>.pdf — one page mapped to the
     insurer's policy lifecycle.

What changed since the July 2026 pack: the directors' letterhead standard
(_letterhead.py); the claim checker (live 9 Oct 2026, measured against UN-mapped
floods); the pre-season risk profile (live 11 Oct 2026); NAIC's own workspace
(live 1 Dec 2026); the radar flood flags now judged against each LGA's own
season with a rain requirement; limits written as "How we report"; and a
fraud-control line the July brief carried without a feature behind it removed.

House rules: no em-dashes in outbound copy; every figure measured and dated;
never an accuracy figure for the flood flags; downloads are not offered, reports
are delivered by Bizra.

    apps/api/.venv/Scripts/python.exe docs/partnerships/build_naic_pack.py [YYYY-MM-DD]
"""
from __future__ import annotations

import sys
from datetime import date
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.enums import TA_JUSTIFY
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.platypus import Image, KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

sys.path.insert(0, str(Path(__file__).parent))
from _letterhead import (  # noqa: E402
    BOTTOM_MARGIN, DGREEN, INK, MUTED, SERIF, SERIF_B, SERIF_I, draw_footer, letterhead,
)

DOWNLOADS = Path(r"C:\Users\HP\Downloads")
SIGNATURE = DOWNLOADS / "ceo_signature_clean.png"
AMBER = colors.HexColor("#8a5a00")
TINT = colors.HexColor("#f1f6f2")
AMBER_TINT = colors.HexColor("#fbf4e4")

LETTER_DATE = date.fromisoformat(sys.argv[1]) if len(sys.argv) > 1 else date.today()
TAG = LETTER_DATE.strftime("%b%Y")
OUT_LETTER = DOWNLOADS / f"NAIC_Introduction_Letter_{TAG}.pdf"
OUT_BRIEF = DOWNLOADS / f"EconomicBridge_Insurance_Brief_{TAG}.pdf"

# ── Figures, each measured and dated. Change them only with a new measurement.
LGAS, REGIONS = 447, 10                         # live coverage
PORTFOLIO_RP10_HA = "about 446,000"            # /workspace/portfolio: 446,187 ha, 8 Nigerian areas, 1 Dec 2026
KEBBI_RP10_HA = "185,500"                       # risk round through 2025, Kebbi
CLAIMS_INSIDE, CLAIMS_INSIDE_N = 17, 24         # claim check vs UNOSAT-mapped floods, Oct 2026
CLAIMS_CONTROL, CLAIMS_CONTROL_N = 0, 12
KEBBI_NAMED_LGAS = 11                           # LGAs named in the Sept 2024 public record

body = ParagraphStyle("body", fontName=SERIF, fontSize=10.2, leading=12.8, textColor=INK,
                      alignment=TA_JUSTIFY, spaceAfter=4.6)
left = ParagraphStyle("left", parent=body, alignment=0, spaceAfter=1.5)
subj = ParagraphStyle("subj", parent=body, fontName=SERIF_B, alignment=0, textColor=DGREEN,
                      spaceBefore=6, spaceAfter=6)
item = ParagraphStyle("item", parent=body, leftIndent=14, firstLineIndent=-14)


def _signature() -> list:
    if not SIGNATURE.exists():
        return [Spacer(1, 34)]
    iw, ih = ImageReader(str(SIGNATURE)).getSize()
    w = 66
    return [Image(str(SIGNATURE), width=w, height=w * ih / iw, hAlign="LEFT")]


def build_letter(portfolio_rp10: str) -> None:
    doc = SimpleDocTemplate(str(OUT_LETTER), pagesize=A4, leftMargin=62, rightMargin=62,
                            topMargin=24, bottomMargin=BOTTOM_MARGIN,
                            title="EconomicBridge: satellite evidence for agricultural insurance",
                            author="Bizra Farms Integrated Nigeria Limited")
    story = letterhead(logo_width=80) + [
        Spacer(1, 8),
        Paragraph(LETTER_DATE.strftime("%d %B %Y").lstrip("0"), left),
        Spacer(1, 5),
        Paragraph("The Managing Director / Chief Executive", left),
        Paragraph("Nigerian Agricultural Insurance Corporation (NAIC)", left),
        Paragraph("Corporate Headquarters, Abuja", left),
        Spacer(1, 4),
        Paragraph("Dear Sir/Madam,", left),
        Paragraph("SATELLITE EVIDENCE FOR AGRICULTURAL CLAIMS AND UNDERWRITING", subj),
        Paragraph(
            "We write to introduce EconomicBridge, a Nigerian satellite intelligence platform operated by "
            "Bizra Farms Integrated Nigeria Limited, and to invite the Corporation to a briefing and a joint "
            "validation exercise in a state and season of its choosing.", body),
        Paragraph(
            f"EconomicBridge is live at economicbridge.org. It turns open satellite data from the European "
            f"Copernicus programme and NASA into evidence at Local Government Area level across {LGAS} LGAs "
            f"in {REGIONS} pilot regions, eight of them in Nigeria. The method is patent pending in Nigeria (NG/PT/NC/O/2026/23780). Three services "
            f"for an agricultural insurer are already running:", body),
        Paragraph(
            f"<b>1. Claims verification.</b> For each insured plot and its reported loss date, the platform "
            f"compares Sentinel-1 radar, which sees open water through cloud, and Sentinel-2 vegetation "
            f"readings before and after the loss, and states whether the satellite record supports the claim, "
            f"partly supports it, or calls for a field visit. It never rejects a claim. Tested on points inside "
            f"the flood extents mapped by the United Nations (UNOSAT) for Kebbi in September 2024 and Kogi in "
            f"October 2022, it found flood evidence at {CLAIMS_INSIDE} of {CLAIMS_INSIDE_N} points, and at "
            f"{CLAIMS_CONTROL} of {CLAIMS_CONTROL_N} control points outside the mapped water.", item),
        Paragraph(
            f"<b>2. Pre-season risk profile.</b> Every LGA is banded for flood, drought and failed rains from "
            f"CHIRPS rainfall since 1991, the GloFAS 1-in-10 and 1-in-100 year flood zones laid over ESA "
            f"WorldCover farmland, and the flood extents mapped in 2022 and 2024. Across the eight Nigerian "
            f"pilot areas, {portfolio_rp10} hectares of farmland lie in the 1-in-10 year flood zone; in Kebbi "
            f"alone, about {KEBBI_RP10_HA}.", item),
        Paragraph(
            "<b>3. A workspace of the Corporation's own.</b> NAIC officers would sign in to a workspace "
            "carrying the Corporation's name and covering the Nigerian pilot states: the day's picture across "
            "the portfolio, cases on recorded disasters and satellite flags, measured storms, the ECMWF 15-day "
            "forecast and the claims desk. Officers record notes and field checks against each satellite flag, "
            "and those records become the Corporation's own evidence, season after season.", item),
        Paragraph(
            f"We report what we have tested as well as what we offer. Against the documented September 2024 "
            f"flooding in Kebbi, three early detection methods missed all {KEBBI_NAMED_LGAS} LGAs named in the "
            f"public record: that flooding came from upstream rain and reservoir operation, not local rain. Our "
            f"radar flood flags are therefore leads for a field check, not loss triggers, and the field checks "
            f"recorded by the Corporation's officers are what would turn them into one.", body),
        Paragraph(
            "We therefore propose a joint validation rather than a demonstration: a retrospective analysis "
            "over a state and season of the Corporation's choosing, with the method fixed in writing before "
            "we see the outcome and the results shared in full, whatever they show. Should it establish a "
            "defensible basis, a one season paid pilot in one or two states would follow, with service levels "
            "and data protection terms (NDPA 2023) in writing. We would welcome a meeting in Abuja at the "
            "Corporation's convenience.", body),
        KeepTogether([
            Paragraph("Yours faithfully,", left),
            *_signature(),
            Paragraph("<b>Abdullahi Zuru Ibrahim</b>", left),
            Paragraph("Director / Chief Executive Officer", left),
            Paragraph("Bizra Farms Integrated Nigeria Limited", left),
            Spacer(1, 2),
            Paragraph("<i>Encl.: Satellite Evidence for Agricultural Insurance (one page brief); "
                      "System Architecture.</i>", ParagraphStyle("encl", parent=left, fontSize=9.2,
                                                                textColor=MUTED)),
        ]),
    ]
    doc.build(story, onFirstPage=draw_footer, onLaterPages=draw_footer)
    print("built", OUT_LETTER)


# ═════════════════ the brief ═════════════════
b_title = ParagraphStyle("bt", fontName=SERIF_B, fontSize=16.5, leading=20, textColor=DGREEN,
                         alignment=1, spaceBefore=6, spaceAfter=2)
b_sub = ParagraphStyle("bs", fontName=SERIF_I, fontSize=9.5, leading=12, textColor=MUTED,
                       alignment=1, spaceAfter=8)
b_body = ParagraphStyle("bb", fontName=SERIF, fontSize=9.6, leading=12.4, textColor=INK,
                        alignment=TA_JUSTIFY, spaceAfter=3.5)
b_head = ParagraphStyle("bh", fontName=SERIF_B, fontSize=9.6, leading=12, textColor=DGREEN)


def _section(label: str, paras: list[str], *, tint=TINT, accent=DGREEN) -> Table:
    head = ParagraphStyle("sh", parent=b_head, textColor=accent)
    rows = [[Paragraph(label, head)]] + [[Paragraph(p, b_body)] for p in paras]
    t = Table(rows, colWidths=[A4[0] - 2 * 50])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), tint),
        ("LINEABOVE", (0, 0), (-1, 0), 0.9, accent),
        ("LEFTPADDING", (0, 0), (-1, -1), 7), ("RIGHTPADDING", (0, 0), (-1, -1), 7),
        ("TOPPADDING", (0, 0), (-1, -1), 2.2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.2),
    ]))
    return t


def build_brief(portfolio_rp10: str) -> None:
    doc = SimpleDocTemplate(str(OUT_BRIEF), pagesize=A4, leftMargin=50, rightMargin=50,
                            topMargin=26, bottomMargin=BOTTOM_MARGIN,
                            title="Satellite Evidence for Agricultural Insurance",
                            author="Bizra Farms Integrated Nigeria Limited")
    story = letterhead(logo_width=92) + [
        Paragraph("Satellite Evidence for Agricultural Insurance", b_title),
        Paragraph(f"EconomicBridge, live at economicbridge.org  \u2022  {LGAS} LGAs in {REGIONS} pilot regions  "
                  f"\u2022  patent pending NG/PT/NC/O/2026/23780  \u2022  {LETTER_DATE.strftime('%B %Y')}", b_sub),
        _section("THE OPERATIONAL PROBLEM", [
            "Agricultural loss assessment in Nigeria is slow and expensive: adjusters travel to remote, often "
            "flooded farms, claims age while the evidence fades, and underwriting is done with little "
            "location specific risk data."]),
        Spacer(1, 5),
        _section("ACROSS THE POLICY LIFECYCLE", [
            f"<b>1. Underwriting.</b> A pre-season risk profile for every LGA: flood, drought and failed-rains "
            f"bands from CHIRPS rainfall since 1991, GloFAS 1-in-10 and 1-in-100 year flood zones over ESA "
            f"WorldCover farmland, the 2022 and 2024 mapped flood extents, and the people living there (HRSL). "
            f"Across the eight Nigerian pilot areas, {portfolio_rp10} ha of farmland lie in the 1-in-10 year zone.",
            "<b>2. In-season monitoring.</b> Daily Sentinel scans of surface water and vegetation per LGA, "
            "storms measured from half-hourly NASA IMERG rainfall, and the ECMWF 15-day forecast with its "
            "chance of heavy rain, by dashboard and scheduled email digest.",
            f"<b>3. Claims verification.</b> For each plot and loss date: radar open water and vegetation, "
            f"before and after the loss, with every satellite pass listed. Results read: supports, partly "
            f"supports, or field visit needed. Never a rejection. Against UN-mapped floods (Kebbi 2024, Kogi "
            f"2022): flood evidence at {CLAIMS_INSIDE} of {CLAIMS_INSIDE_N} points inside the water, "
            f"{CLAIMS_CONTROL} of {CLAIMS_CONTROL_N} outside it.",
            "<b>4. Fraud control.</b> The same before-and-after record on every claimed plot: a claim where "
            "neither radar nor vegetation changed around the loss date is routed to a field visit, with the "
            "passes that show it.",
            "<b>5. The Corporation's workspace.</b> Its own landing page: the portfolio today, cases on recorded "
            "disasters and satellite flags, notes and field checks by its officers, the disaster record, the "
            "risk map, the forecast and the claims desk. Officers' field checks build the Corporation's own "
            "evidence base over time.",
            "<b>6. Enterprise delivery.</b> An isolated workspace, role based access, audit logged actions, an "
            "NDPA 2023 data protection addendum, a 99.5% availability service level with externally measured "
            "uptime, and a rehearsed, documented recovery procedure."]),
        Spacer(1, 5),
        _section("HOW WE REPORT", [
            f"<b>Flood flags are leads until a trigger passes a test on real floods.</b> Against the "
            f"documented September 2024 Kebbi flooding, three early methods identified none of the "
            f"{KEBBI_NAMED_LGAS} LGAs in the public record: that flooding came from upstream rain and "
            f"reservoir release. Radar flags are now judged against each LGA's own season and need measured "
            f"rain, so the end of the rains is no longer read as flooding.",
            "<b>Every figure is measured and dated.</b> No yield forecasts without locally calibrated data. "
            "Leaf photograph diagnosis declines to answer when a photograph is unlike its training images, "
            "rather than guess. Reference "
            "imagery is labelled as such. Every statement here can be checked live at economicbridge.org."],
            tint=AMBER_TINT, accent=AMBER),
        Spacer(1, 5),
        _section("PROPOSED ENGAGEMENT", [
            "<b>Step 1.</b> A briefing in Abuja and a joint validation: a retrospective analysis over a state "
            "and season of NAIC's choosing, method fixed in writing first, results shared in full.",
            "<b>Step 2.</b> A one season paid pilot in one or two states: the risk profile before the season, "
            "monitoring through it, claims verification on request, and the Corporation's workspace "
            "throughout. Service level agreement and NDPA addendum at signature; commercial terms on request."]),
    ]
    doc.build(story, onFirstPage=draw_footer, onLaterPages=draw_footer)
    print("built", OUT_BRIEF)


if __name__ == "__main__":
    figure = PORTFOLIO_RP10_HA
    if "{" in figure:
        raise SystemExit("Set PORTFOLIO_RP10_HA from the live /workspace/portfolio total first.")
    build_letter(figure)
    build_brief(figure)
