module.exports = async (eventBody, userArgs) => {
  try {
    const { SallaDatabase } = userArgs || {};
    const merchant = eventBody.merchant;
    const productId = eventBody.data && eventBody.data.id;
    if (!SallaDatabase || !merchant || !productId) return;

    await SallaDatabase.removeProductFromBundles(merchant, productId);
    console.log("Bundles cleaned for deleted product:", productId);
  } catch (err) {
    console.log("product.deleted error: ", err);
  }
};