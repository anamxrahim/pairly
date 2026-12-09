class SallaDatabase {
  constructor(DATABASE_ORM) {
    this.Database = require("../helpers/ORMs/" + DATABASE_ORM);
    this.DATABASE_ORM = DATABASE_ORM;
  }

  async connect() {
    try {
      this.connection = this.connection || (await this.Database.connect());
      return this.connection;
    } catch (err) {
      console.log("Error connecting to database: ", err);
      return null;
    }
  }

  async retrieveUser(data, includeRelatedData) {
    // make sure we are connected even if connect() wasn't called yet
    await this.connect();

    if (this.DATABASE_ORM === "TypeORM") {
      const userRepository = this.connection.getRepository("User");
      return await userRepository.findOne({
        where: { ...data },
        relations: includeRelatedData ? ["oauthId"] : [],
      });
    }

    if (this.DATABASE_ORM === "Sequelize") {
      const user = await this.connection.models.User.findOne({
        where: { ...data },
      });

      if (!user || !includeRelatedData) return user;

      const oauth = await this.connection.models.OauthTokens.findOne({
        where: { user_id: user.id },
      });

      // attach the token row as `oauthId` so it matches the Mongoose shape
      return {
        ...user.get({ plain: true }),
        oauthId: oauth ? oauth.get({ plain: true }) : null,
      };
    }

    if (this.DATABASE_ORM === "Mongoose") {
      return includeRelatedData
        ? await this.connection.Mongoose.models.User.findOne(data).populate({
            path: "oauthId",
            select: "access_token",
          })
        : await this.connection.Mongoose.models.User.findOne(data);
    }
  }

  async saveUser(data) {
    if (this.DATABASE_ORM === "Sequelize") {
      let user = await this.connection.models.User.findOne({
        where: { email: data.email },
      });

      if (!user) {
        user = await this.connection.models.User.create(data);
      }

      return user.id;
    }

    if (this.DATABASE_ORM === "Mongoose") {
      const userObj =
        await this.connection.Mongoose.models.User.findOneAndUpdate(
          { email: data.email },
          data,
          { upsert: true, new: true }
        );

      return userObj._id;
    }
  }

  async saveOauth({ user_id, ...data }) {
    if (this.DATABASE_ORM === "Sequelize") {
      let oauth = await this.connection.models.OauthTokens.findOne({
        where: { user_id },
      });

      if (oauth) {
        await oauth.update(data);
      } else {
        oauth = await this.connection.models.OauthTokens.create({
          user_id,
          ...data,
        });
      }

      return oauth;
    }

    if (this.DATABASE_ORM === "Mongoose") {
      const results =
        await this.connection.Mongoose.models.oAuthToken.findOneAndUpdate(
          { user: user_id },
          { user: user_id, ...data },
          { upsert: true, new: true }
        );

      await this.connection.Mongoose.models.User.findOneAndUpdate(
        { _id: user_id },
        { $set: { oauthId: results._id } },
        { new: true }
      );

      return results;
    }
  }
   async getBundles(merchant) {
    await this.connect();
    return await this.connection.models.Bundles.findAll({
      where: { merchant: String(merchant) },
      order: [["id", "DESC"]],
      raw: true,
    });
  }

  async getBundleByProduct(merchant, productId) {
    await this.connect();
    return await this.connection.models.Bundles.findOne({
      where: {
        merchant: String(merchant),
        main_product_id: String(productId),
        is_active: true,
      },
      raw: true,
    });
  }

  async saveBundle({ id, merchant, ...data }) {
    await this.connect();
    const { Bundles } = this.connection.models;
    merchant = String(merchant);

    if (id) {
      const bundle = await Bundles.findOne({ where: { id, merchant } });
      if (!bundle) return null;
      await bundle.update(data);
      return bundle.get({ plain: true });
    }
    const created = await Bundles.create({ merchant, ...data });
    return created.get({ plain: true });
  }

  async toggleBundle(id, merchant) {
    await this.connect();
    const bundle = await this.connection.models.Bundles.findOne({
      where: { id, merchant: String(merchant) },
    });
    if (!bundle) return null;
    await bundle.update({ is_active: !bundle.is_active });
    return bundle.get({ plain: true });
  }

  async deleteBundle(id, merchant) {
    await this.connect();
    return await this.connection.models.Bundles.destroy({
      where: { id, merchant: String(merchant) },
    });
  }

  async deleteBundlesByProduct(merchant, productId) {
    await this.connect();
    await this.connection.models.Bundles.destroy({
      where: { merchant: String(merchant), main_product_id: String(productId) },
    });
  }
  async getTokenByMerchant(merchant) {
    await this.connect();
    const oauth = await this.connection.models.OauthTokens.findOne({
      where: { merchant: Number(merchant) },
      raw: true,
    });
    return oauth ? oauth.access_token : null;
  }
  async removeProductFromBundles(merchant, productId) {
    await this.connect();
    const { Bundles } = this.connection.models;
    merchant = String(merchant);
    productId = String(productId);

    // delete bundles where this product is the main product
    await Bundles.destroy({ where: { merchant, main_product_id: productId } });

    // remove it from other bundles' related lists
    const all = await Bundles.findAll({ where: { merchant } });
    for (const b of all) {
      const list = b.related_products || [];
      if (!list.includes(productId)) continue;
      const next = list.filter((id) => id !== productId);
      await b.update({
        related_products: next,
        is_active: next.length >= 2 ? b.is_active : false,
      });
    }
  }
  async getOauthByMerchant(merchant) {
    await this.connect();
    return await this.connection.models.OauthTokens.findOne({
      where: { merchant: Number(merchant) },
      raw: true,
    });
  }

  async updateOauthByMerchant(merchant, data) {
    await this.connect();
    await this.connection.models.OauthTokens.update(data, {
      where: { merchant: Number(merchant) },
    });
  }
}

module.exports = (DATABASE_ORM) => new SallaDatabase(DATABASE_ORM);