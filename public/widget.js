(function () {
  var API = "https://tray-decimal-firewall-attitude.trycloudflare.com";
  function getContext() {
    if (!window.salla || !salla.config) return null;
    var slug = String(salla.config.get("page.slug") || "");
    var productId = salla.config.get("page.id");
    var storeId = salla.config.get("store.id");
    if (slug.indexOf("product") === -1 || !productId || !storeId) return null;
    return { productId: productId, storeId: storeId };
  }

  function el(tag, css, text) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text) e.textContent = text;
    return e;
  }

  function render(products) {
    if (document.getElementById("pairly-widget")) return;

    var isAr = (document.documentElement.lang || "").indexOf("ar") === 0;
    var box = el("section", "max-width:1100px;margin:30px auto;padding:0 16px;");
    box.id = "pairly-widget";
    box.appendChild(
      el("h3", "margin:0 0 14px;font-size:20px;", isAr ? "منتجات مقترحة" : "You may also like")
    );

    var grid = el(
      "div",
      "display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px;"
    );

    products.forEach(function (p) {
      var card = el(
        "a",
        "display:block;border:1px solid #e5e5e5;border-radius:12px;padding:10px;text-decoration:none;color:inherit;background:#fff;"
      );
      if (p.url) card.href = p.url;

      if (p.image) {
        var img = el("img", "width:100%;aspect-ratio:1/1;object-fit:cover;border-radius:8px;");
        img.src = p.image;
        img.alt = p.name;
        card.appendChild(img);
      }
      card.appendChild(el("div", "margin-top:8px;font-size:14px;font-weight:600;", p.name));
      card.appendChild(
        el("div", "margin-top:4px;font-size:14px;color:#555;", p.price + " " + p.currency)
      );
      grid.appendChild(card);
    });

    box.appendChild(grid);
    (document.querySelector("main") || document.body).appendChild(box);
  }

  function run() {
    var ctx = getContext();
    if (!ctx) return;

    fetch(API + "/api/storefront/" + ctx.storeId + "/" + ctx.productId)
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (j.products && j.products.length) render(j.products);
      })
      .catch(function () {});
  }

  if (window.salla && salla.onReady) salla.onReady(run);
  else document.addEventListener("DOMContentLoaded", run);
})();