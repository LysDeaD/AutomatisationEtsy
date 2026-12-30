import contextlib
import json
import os
import sys

# The upstream importer is installed separately at the pinned revision in Docker.
import aliexpress_importer as upstream
from selenium import webdriver


def main():
    product_id = sys.stdin.read(100).strip()
    if not product_id.isdigit() or not 8 <= len(product_id) <= 24:
        raise ValueError("Identifiant produit invalide.")
    url = f"https://www.aliexpress.com/item/{product_id}.html"
    chrome = webdriver.Chrome

    def configured_chrome(*args, **kwargs):
        options = kwargs["options"]
        options._arguments = [arg for arg in options.arguments if not arg.startswith("--remote-debugging-port")]
        options.add_argument("--no-sandbox")
        options.add_argument("--disable-dev-shm-usage")
        options.add_argument("--disable-gpu")
        if os.environ.get("CHROME_BINARY"):
            options.binary_location = os.environ["CHROME_BINARY"]
        driver = chrome(*args, **kwargs)
        driver.set_page_load_timeout(30)
        return driver

    webdriver.Chrome = configured_chrome
    importer = None
    try:
        # Keep stdout exclusively for the JSON response.
        with contextlib.redirect_stdout(sys.stderr):
            importer = upstream.Importer()
            raw = importer._import_product_raw(url)
            importer._import_product_raw = lambda _: raw
            product = importer.import_product(url)
            result = product.asdict()
        print(json.dumps({"product": result, "raw": raw}, ensure_ascii=False))
    finally:
        if importer is not None:
            importer.driver.quit()
            # Upstream also calls quit in its destructor.


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"Lecture AliExpress impossible : {type(error).__name__}", file=sys.stderr)
        sys.exit(1)
