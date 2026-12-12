import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const options = { timestamps: true, versionKey: false };

export const User = model('User', new Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254, index: true },
  password: { type: String, required: true, select: false },
}, options));

export const Service = model('Service', new Schema({
  owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  url: { type: String, required: true, maxlength: 2_048 },
  state: { type: String, enum: ['pending', 'up', 'down'], default: 'pending', index: true },
  lastCheckedAt: { type: Date, default: null },
}, options));

const checkSchema = new Schema({
  service: { type: Schema.Types.ObjectId, ref: 'Service', required: true },
  up: { type: Boolean, required: true },
  latency: { type: Number, required: true, min: 0 },
  // Status 0 means the probe did not get an HTTP response.
  status: { type: Number, required: true, min: 0, max: 599 },
}, options);
checkSchema.index({ service: 1, createdAt: -1 });
// Expire check records after seven days.
checkSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });
export const Check = model('Check', checkSchema);

const incidentSchema = new Schema({
  owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  service: { type: Schema.Types.ObjectId, ref: 'Service', required: true },
  name: { type: String, required: true, maxlength: 80 },
  state: { type: String, enum: ['open', 'acknowledged', 'resolved'], default: 'open' },
  resolvedAt: { type: Date, default: null },
}, options);
incidentSchema.index({ service: 1, state: 1 });
incidentSchema.index({ owner: 1, createdAt: -1 });
export const Incident = model('Incident', incidentSchema);
