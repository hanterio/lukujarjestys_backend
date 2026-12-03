const mongoose = require('mongoose')

const tyomaaraOpvSchema = new mongoose.Schema(
  {
    opettaja: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
    },
    opv: {
      type: Number,
      required: true,
      min: 0,
    },
    kouluId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Koulu',
      required: true,
    },
    lukuvuosiId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Lukuvuosi',
      required: true,
    },
  },
  {
    timestamps: true,
  }
)

tyomaaraOpvSchema.index(
  { kouluId: 1, lukuvuosiId: 1, opettaja: 1 },
  { unique: true }
)

tyomaaraOpvSchema.set('toJSON', {
  transform: (document, returnedObject) => {
    returnedObject.id = returnedObject._id.toString()
    delete returnedObject._id
    delete returnedObject.__v
  },
})

module.exports = mongoose.model('TyomaaraOpv', tyomaaraOpvSchema)
