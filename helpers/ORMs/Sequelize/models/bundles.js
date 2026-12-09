"use strict";
const { Model } = require("sequelize");
module.exports = (sequelize, DataTypes) => {
  class Bundles extends Model {
    static associate(models) {
      // define association here
    }
  }
  Bundles.init(
    {
      merchant: { type: DataTypes.STRING, allowNull: false },
      main_product_id: { type: DataTypes.STRING, allowNull: false },
      // ordered array of 2-4 product ids, e.g. ["123","456"]
      related_products: { type: DataTypes.JSON, allowNull: false },
      is_active: { type: DataTypes.BOOLEAN, defaultValue: true },
    },
    {
      sequelize,
      modelName: "Bundles",
      tableName: "bundles",
    }
  );
  return Bundles;
};