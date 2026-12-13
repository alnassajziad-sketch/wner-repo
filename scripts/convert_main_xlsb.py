#!/usr/bin/env python3
"""Stream only the MAIN sheet from an XLSB workbook into UTF-8 CSV."""
import argparse
import csv
from pathlib import Path
from pyxlsb import open_workbook


def cell_text(value):
    """Keep long pallet IDs exact: Excel floats must not become 9.92E+11 in the CSV."""
    if isinstance(value, float):
        if value.is_integer():
            return str(int(value))
        return f"{value:.6f}".rstrip('0').rstrip('.')
    return '' if value is None else value


def convert(source: Path, destination: Path, batch_size: int = 5000) -> tuple[int, int]:
    destination.parent.mkdir(parents=True, exist_ok=True)
    rows_written = 0
    with open_workbook(str(source)) as workbook:
        if 'main' not in workbook.sheets:
            raise ValueError("Workbook has no 'main' sheet")
        with workbook.get_sheet('main') as sheet, destination.open('w', encoding='utf-8-sig', newline='') as output:
            writer = csv.writer(output, lineterminator='\n')
            batch = []
            for row in sheet.rows():
                batch.append([cell_text(cell.v) for cell in row])
                if len(batch) >= batch_size:
                    writer.writerows(batch)
                    rows_written += len(batch)
                    batch.clear()
            if batch:
                writer.writerows(batch)
                rows_written += len(batch)
    return rows_written, destination.stat().st_size


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    parser.add_argument('--batch-size', type=int, default=5000)
    args = parser.parse_args()
    if args.batch_size < 1:
        parser.error('--batch-size must be positive')
    rows, size = convert(args.source, args.destination, args.batch_size)
    print(f"Converted sheet MAIN: {rows} rows, {size} bytes -> {args.destination}")


if __name__ == '__main__':
    main()
