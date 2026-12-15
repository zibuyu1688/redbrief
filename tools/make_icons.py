#!/usr/bin/env python3
"""生成 RedBrief 扩展图标（无需第三方依赖，用 macOS 自带 sips）。"""
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "icons"
if not ICONS.exists():
    ICONS.mkdir()

SIZES = [16, 48, 128]

# 用 Python 标准库写一个最简 PNG（纯色圆角方形 + 白色 R 不好手绘，
# 这里用 CoreGraphics 通过 swift 生成高质量图标；若无 swift 则退回纯色 PNG）。
SWIFT = r'''
import AppKit
import Foundation

let args = CommandLine.arguments
guard args.count >= 3, let size = Int(args[1]) else { exit(1) }
let out = args[2]

let canvas = NSImage(size: NSSize(width: size, height: size))
canvas.lockFocus()

// 背景圆角方块
let s = CGFloat(size)
let rect = NSRect(x: s*0.06, y: s*0.06, width: s*0.88, height: s*0.88)
let path = NSBezierPath(roundedRect: rect, xRadius: s*0.22, yRadius: s*0.22)
NSColor(calibratedRed: 1.0, green: 0.27, blue: 0.0, alpha: 1.0).setFill()
path.fill()

// 白色 R
let fontSize = s * 0.56
let font = NSFont.boldSystemFont(ofSize: fontSize)
let style = NSMutableParagraphStyle()
style.alignment = .center
let attrs: [NSAttributedString.Key: Any] = [
    .font: font,
    .foregroundColor: NSColor.white,
    .paragraphStyle: style,
]
let str = NSAttributedString(string: "R", attributes: attrs)
let textRect = NSRect(x: 0, y: s*0.13, width: s, height: s*0.74)
str.draw(in: textRect)

canvas.unlockFocus()

guard let tiff = canvas.tiffRepresentation,
      let rep = NSBitmapImageRep(data: tiff),
      let png = rep.representation(using: .png, properties: [:]) else { exit(2) }
try? png.write(to: URL(fileURLWithPath: out))
'''


def main():
    swift = ICONS / "_gen.swift"
    swift.write_text(SWIFT, encoding="utf-8")
    compiled = ICONS / "_gen"
    try:
        subprocess.run(["swiftc", str(swift), "-o", str(compiled)], check=True)
        for size in SIZES:
            subprocess.run([str(compiled), str(size), str(ICONS / f"icon{size}.png")], check=True)
        print("OK: " + ", ".join(str(ICONS / f"icon{s}.png") for s in SIZES))
    except Exception as e:
        print(f"swift 生成失败: {e}")
        raise
    finally:
        for p in (swift, compiled):
            if p.exists():
                p.unlink()


if __name__ == "__main__":
    main()
