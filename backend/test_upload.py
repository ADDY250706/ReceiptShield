
import asyncio
from pathlib import Path
from fastapi import UploadFile

from upload import save_receipt


async def main():
    image_path = Path(__file__).resolve().parent.parent / "ai_engine" / "demo_images" / "3.jpg"

    with image_path.open("rb") as image:
        upload = UploadFile(
            filename="test_receipt.jpg",
            file=image
        )

        result = await save_receipt(upload)

    print("\nUPLOAD SUCCESSFUL")
    for key, value in result.items():
        print(f"{key}: {value}")


if __name__ == "__main__":
    asyncio.run(main())
