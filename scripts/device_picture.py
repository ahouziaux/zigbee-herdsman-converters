#!/usr/bin/env python3
"""Turn a product photo into a zigbee2mqtt.io device picture: PNG, 512x512, transparent background.

The pull request check in Koenkk/zigbee-herdsman-converters (.github/scripts/device_picture.cjs) requires
a 512x512 PNG whose background is transparent (at least one corner with alpha < 128).

Usage:
    python3 device_picture.py photo.jpg NAVILINK-125.png                 # background removed by rembg (default)
    python3 device_picture.py photo.jpg NAVILINK-125.png --method white  # photo on a plain white background, no rembg
    python3 device_picture.py --check NAVILINK-125.png                   # only run the pull request check

Name the outputs after the model with spaces replaced by dashes (NAVILINK-SIF.png, NAVILINK-125.png):
GitHub uses the file name as alt text, which is how the check maps a picture to its model.

Requirements: Pillow. The default method also needs rembg (pip install "rembg[cpu]"), which downloads its
model from GitHub the first time.
"""

import argparse
import sys

from PIL import Image, ImageChops, ImageDraw

SIZE = 512
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def remove_background_rembg(image: Image.Image, model: str) -> Image.Image:
    try:
        from rembg import new_session, remove
    except ImportError:
        sys.exit('rembg is not installed: pip install "rembg[cpu]", or use --method white for a plain white background')
    return remove(image, session=new_session(model)).convert("RGBA")


def remove_background_white(image: Image.Image, tolerance: int) -> Image.Image:
    """Makes the near-white area connected to the corners transparent. White areas inside the device are kept."""
    filled = image.convert("RGB")
    marker = (255, 0, 255)
    width, height = filled.size
    for corner in [(0, 0), (width - 1, 0), (0, height - 1), (width - 1, height - 1)]:
        if all(channel >= 255 - tolerance for channel in filled.getpixel(corner)):
            ImageDraw.floodfill(filled, corner, marker, thresh=tolerance)
    red, green, blue = filled.split()
    is_marker = ImageChops.multiply(
        ImageChops.multiply(red.point(lambda v: 255 if v == 255 else 0), green.point(lambda v: 255 if v == 0 else 0)),
        blue.point(lambda v: 255 if v == 255 else 0),
    )
    result = image.convert("RGBA")
    result.putalpha(ImageChops.darker(result.getchannel("A"), ImageChops.invert(is_marker)))
    return result


def to_square(image: Image.Image, padding: float) -> Image.Image:
    alpha = image.getchannel("A").point(lambda value: 0 if value < 10 else value)
    image.putalpha(alpha)
    box = alpha.getbbox()
    if box is None:
        sys.exit("Nothing left after removing the background")
    device = image.crop(box)
    side = round(max(device.size) * (1 + 2 * padding))
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(device, ((side - device.width) // 2, (side - device.height) // 2), device)
    return canvas.resize((SIZE, SIZE), Image.LANCZOS)


def check(path: str) -> list[str]:
    """Same rules as device_picture.cjs: PNG, 512x512, at least one transparent corner."""
    problems = []
    with open(path, "rb") as file:
        if file.read(8) != PNG_SIGNATURE:
            return ["not a PNG"]
    image = Image.open(path)
    if image.size != (SIZE, SIZE):
        problems.append(f"{image.width}x{image.height}, expected {SIZE}x{SIZE}")
    rgba = image.convert("RGBA")
    corners = [(0, 0), (rgba.width - 1, 0), (0, rgba.height - 1), (rgba.width - 1, rgba.height - 1)]
    if not any(rgba.getpixel(corner)[3] < 128 for corner in corners):
        problems.append("background is not transparent (all four corners are opaque)")
    return problems


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("input", nargs="?", help="product photo (JPEG, PNG, WebP...)")
    parser.add_argument("output", nargs="?", help="PNG to write, e.g. NAVILINK-125.png")
    parser.add_argument("--method", choices=["rembg", "white"], default="rembg", help="background removal (default: rembg)")
    parser.add_argument("--model", default="isnet-general-use", help="rembg model (default: isnet-general-use)")
    parser.add_argument("--tolerance", type=int, default=12, help="--method white: how far from pure white still counts as background (default: 12)")
    parser.add_argument("--padding", type=float, default=0.06, help="margin around the device, as a share of its size (default: 0.06)")
    parser.add_argument("--check", metavar="PNG", help="only check an existing picture against the pull request rules")
    args = parser.parse_args()

    if args.check:
        problems = check(args.check)
        print(f"{args.check}: " + ("OK" if not problems else "; ".join(problems)))
        sys.exit(1 if problems else 0)
    if not args.input or not args.output:
        parser.error("input and output are required unless --check is used")

    image = Image.open(args.input)
    image.load()
    if args.method == "rembg":
        image = remove_background_rembg(image.convert("RGB"), args.model)
    else:
        image = remove_background_white(image, args.tolerance)
    to_square(image, args.padding).save(args.output, "PNG", optimize=True)

    problems = check(args.output)
    print(f"{args.output}: " + ("OK, ready to drop into the pull request" if not problems else "; ".join(problems)))
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
