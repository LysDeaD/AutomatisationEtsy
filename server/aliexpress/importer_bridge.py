import contextlib
import json
import os
import re
import sys
from urllib.parse import urlparse

import aliexpress_importer as upstream
from selenium import webdriver
from selenium.webdriver.support.ui import WebDriverWait


def modern_product(driver, product_id):
    # Read the rendered, visible product page. Do not interact with challenges.
    def read_page(browser):
        return browser.execute_script("""
          const visible = el => el && el.getClientRects().length ? (el.innerText || '').trim() : '';
          const title = visible(document.querySelector('[data-pl="product-title"]'));
          if (!title) return null;
          const price = visible(document.querySelector('[data-pl="product-price"], [class*="price--currentPriceText"]'));
          const seller = visible(document.querySelector('[data-pl="store-name"]'));
          const image = document.querySelector('meta[property="og:image"]')?.content || null;
          return {title, price, seller, image};
        """)
    try:
        page = WebDriverWait(driver, 10).until(read_page)
    except Exception:
        return None
    price, currency = None, None
    match = re.search(r'(€|US\s*\$|£)\s*([\d.,\s]+)|([\d.,\s]+)\s*(€|£)', page["price"] or "")
    if match:
        symbol = match.group(1) or match.group(4)
        number = (match.group(2) or match.group(3)).replace(" ", "").replace("\u00a0", "")
        if "," in number and "." in number:
            number = number.replace(".", "").replace(",", ".") if number.rfind(",") > number.rfind(".") else number.replace(",", "")
        else:
            number = number.replace(",", ".")
        try:
            price = float(number)
            currency = {"€":"EUR", "£":"GBP"}.get(symbol, "USD")
        except ValueError:
            pass
    return {
        "product": {"id":product_id, "name":page["title"], "currency":currency,
                    "images":[page["image"]] if page["image"] else [], "props":[], "skus":[],
                    "shipping_fee":None, "displayPrice":price},
        "raw": {"sellerComponent":{"storeName":page["seller"]}},
        "source":"browser-page"
    }


def main():
    request = json.loads(sys.stdin.read(1000))
    product_id, host = str(request["id"]), str(request["host"])
    allowed = r"(?:[a-z0-9-]+\.)*aliexpress\.(?:com|us|ru|es|fr|it|de|nl|pl|pt|tr|kr|jp|br|mx|au|ca|co\.uk)"
    if not re.fullmatch(r"\d{8,24}", product_id) or not re.fullmatch(allowed, host, re.I):
        raise ValueError("Invalid product link")
    url = f"https://{host}/item/{product_id}.html"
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
        with contextlib.redirect_stdout(sys.stderr):
            importer = upstream.Importer()
            try:
                raw = importer._import_product_raw(url)
                if not isinstance(raw, dict) or not raw.get("productInfoComponent"):
                    raise ValueError("Legacy page format unavailable")
                importer._import_product_raw = lambda _: raw
                result = {"product":importer.import_product(url).asdict(), "raw":raw}
            except Exception:
                # The upstream project expects the older runParams.data format.
                result = modern_product(importer.driver, product_id)
                if result is None:
                    raise RuntimeError("Product page not rendered")
        print(json.dumps(result, ensure_ascii=False))
    finally:
        if importer is not None:
            importer.driver.quit()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"AliExpress reader: {type(error).__name__}", file=sys.stderr)
        sys.exit(1)
