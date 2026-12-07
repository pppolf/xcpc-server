import mongoose, { Schema } from 'mongoose';

const schema = new Schema({
  _id: { type: String, required: true }, // Verified website user ID, including SQL BIGINT IDs.
  available: { type: Boolean, required: true },
  total: { type: Number, default: null },
  platforms: [{
    _id: false,
    name: { type: String, required: true },
    count: { type: Number, required: true },
  }],
  syncedAt: { type: Date, required: true },
}, { versionKey: false, collection: 'website_practice_totals' });

export default mongoose.model('WebsitePracticeTotal', schema);
