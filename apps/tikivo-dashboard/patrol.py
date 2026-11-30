"""Tikivo patrol spreadsheet date, layout and metric rules."""
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
import math
import re

ADS_HEADERS = ["时间", "消耗", "ROI", "单量", "ROI设置"]
UNKNOWN = {"", "-", "—", "–", "N/A", "NA", "未知", "待采集", "待更新"}
TOTAL_NAMES = {"小计", "总计", "合计", "subtotal", "total"}
CST = timezone(timedelta(hours=8))

def _text(value):
    if value is None:
        return ""
    if isinstance(value, (dict, list, bool)):
        raise ValueError("单元格应为文本或数字，不能包含复合对象")
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError("单元格数字不是有限值")
    return str(value).strip()


def _unknown(value):
    return _text(value).upper() in UNKNOWN


def _number(value, label, integer=False):
    if _unknown(value):
        return None
    text = _text(value)
    if "," in text:
        if not re.fullmatch(r"\d{1,3}(?:,\d{3})+(?:\.\d+)?", text):
            raise ValueError(f"{label}数字格式不明确")
        text = text.replace(",", "")
    try:
        result = Decimal(text)
    except InvalidOperation:
        raise ValueError(f"{label}不是有效数字，不会补零") from None
    if not result.is_finite() or result < 0 or (integer and result != result.to_integral_value()):
        raise ValueError(f"{label}必须为非负{'整数' if integer else '有限数'}")
    if result > Decimal("1e15"):
        raise ValueError(f"{label}超出可可靠处理的数值范围")
    return int(result) if integer else float(result)


def _day(value):
    try:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            if not math.isfinite(value) or value != int(value):
                raise ValueError()
            return (date(1899, 12, 30) + timedelta(days=int(value))).isoformat()
        match = re.fullmatch(r"(\d{4})[年/-](\d{1,2})[月/-](\d{1,2})(?:日)?(?:\s+(?:星期|周)[一二三四五六日天])?", _text(value))
        if not match:
            raise ValueError()
        return date(*map(int, match.groups())).isoformat()
    except (ValueError, OverflowError):
        raise ValueError("广告行日期无效，请保留完整年月日或电子表格日期序号") from None


def _matrix(values):
    if not isinstance(values, list) or len(values) > 5000:
        raise ValueError("表格必须为不超过 5000 行的二维数组")
    if any(not isinstance(row, list) or len(row) > 500 for row in values):
        raise ValueError("表格行必须为数组且不得超过 500 列")
    return values


def _cell(row, column):
    return row[column] if column < len(row) else None


def _ads_blocks(values):
    """Structural ambiguity blocks the whole read, never just one data row."""
    values = _matrix(values)
    if len(values) < 4:
        raise ValueError("巡店表缺少第 3 行店名或第 4 行表头")
    labels, headings = values[2], values[3]
    blocks = []
    for column in range(max(len(labels), len(headings))):
        if _text(_cell(headings, column)) != "时间":
            continue
        store = _text(_cell(labels, column))
        if store.casefold() in TOTAL_NAMES:
            continue
        # Existing templates place the subtotal name in row 1, not row 3.
        if _text(_cell(values[0], column)).casefold() in TOTAL_NAMES:
            continue
        if not store or [_text(_cell(headings, column + i)) for i in range(5)] != ADS_HEADERS:
            raise ValueError("巡店店名或五列表头已变化，未猜测对应关系")
        blocks.append((column, store))
    if not blocks:
        raise ValueError("未找到【时间、消耗、ROI、单量、ROI设置】巡店模板")
    if len({store for _, store in blocks}) != len(blocks):
        raise ValueError("巡店表出现重复店名，无法唯一定位")
    for (left, _), (right, _) in zip(blocks, blocks[1:]):
        if right - left != 6:
            raise ValueError("巡店表应为每店五列、间隔一列，当前店铺块间隔不一致")
    # Do not silently omit a first/last shop whose date/header cell was damaged.
    # A valid block establishes the grid offset; subtotal columns are explicit.
    starts = {column for column, _ in blocks}
    for column in range(blocks[0][0] % 6, max(len(labels), len(headings)), 6):
        label = _text(_cell(labels, column))
        top_label = _text(_cell(values[0], column))
        if label.casefold() in TOTAL_NAMES or top_label.casefold() in TOTAL_NAMES:
            continue
        if label and column not in starts:
            raise ValueError("巡店表店铺块缺失或表头变化")
    return blocks


def _today():
    return datetime.now(CST).date().isoformat()


def parse_ads_report(values):
    """Isolate row defects without guessing dates from adjacent shops/rows.

    Structurally valid future and ROI-preset-only rows remain reference facts,
    but are explicitly not reported past/current operating performance.
    """
    blocks = _ads_blocks(values)
    rows, issues, date_positions = [], [], {}
    today = _today()
    for column, store in blocks:
        for index, row in enumerate(values[4:], 5):
            base = dict(store=store, source_row=index, source_column=column + 1)
            raw = [_cell(row, column + offset) for offset in range(1, 5)]
            raw_day = _cell(row, column)
            try:
                if _unknown(raw_day):
                    try:
                        if all(_unknown(value) for value in raw):
                            continue
                    except ValueError:
                        pass
                    raise ValueError()
                day = _day(raw_day)
            except ValueError:
                issues.append({**base, "code": "invalid_date", "reason": "本店本行日期缺失或无效，已隔离；未借用其他店铺或相邻行日期"})
                continue
            base["date"] = day
            date_positions.setdefault((store, day), []).append(base)
            try:
                if all(_unknown(value) for value in raw):
                    continue
                numbers = [_number(value, ADS_HEADERS[offset + 1], offset == 2) for offset, value in enumerate(raw)]
            except ValueError:
                issues.append({**base, "code": "invalid_metrics", "reason": "本行广告指标不是明确非负数字/整数，已隔离；未知不会补零"})
                continue
            has_metrics = any(value is not None for value in numbers[:3])
            is_future = day > today
            status = "future" if is_future else "reported" if has_metrics else "preset_only"
            rows.append(dict(**base, cost_usd=numbers[0], roi=numbers[1], orders=numbers[2],
                             roi_setting=numbers[3], has_reported_metrics=has_metrics,
                             reported=has_metrics and not is_future, observation_status=status))
            if is_future:
                issues.append({**base, "code": "future_date", "reason": "来源日期晚于本次读取时的上海日期，保留参考但不作为已发生实绩或最新店铺卡片"})
            elif not has_metrics:
                issues.append({**base, "code": "preset_only", "reason": "只有ROI设置，没有消耗/实际ROI/单量实值，保留配置但不作为最新实绩"})
    conflicts = {key for key, positions in date_positions.items() if len(positions) > 1}
    if conflicts:
        rows = [row for row in rows if (row["store"], row["date"]) not in conflicts]
        # Conflict takes precedence over the potential future/preset label.
        issues = [issue for issue in issues if (issue["store"], issue.get("date")) not in conflicts]
        for key in sorted(conflicts):
            for position in date_positions[key]:
                issues.append({**position, "code": "duplicate_date",
                               "reason": "同店日期重复，已隔离该日期所有冲突行，未二选一或累加"})
    return dict(rows=rows, issues=issues, stores=[store for _, store in blocks],
                excluded_future=sum(row["observation_status"] == "future" for row in rows),
                preset_only=sum(row["observation_status"] == "preset_only" for row in rows),
                classified_on=today)
