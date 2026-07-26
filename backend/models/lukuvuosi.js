const { default: mongoose } = require('mongoose')

const lukuvuosiSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true
  },
  status: {
    type: String,
    enum: ['ACTIVE', 'ARCHIVED'],
    required: true
  },
  /**
   * @deprecated Käytä ryhmatMuokkausSallittu ja tehtavatMuokkausSallittu.
   * Säilytetty migraatiota ja vanhaa dataa varten.
   */
  muokkausSallittu: {
    type: Boolean,
    default: true,
  },
  /** Opettajat voivat lisätä/muokata opetunnuksia Ryhmät-välilehdellä. */
  ryhmatMuokkausSallittu: {
    type: Boolean,
    default: true,
  },
  /** Opettajat voivat lisätä tehtäviä ja kommentteja Työmäärälaskurissa. */
  tehtavatMuokkausSallittu: {
    type: Boolean,
    default: true,
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  /** Lukuvuodet ovat koulukohtaisia; sama näyttönimi sallittu eri kouluilla. */
  kouluId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Koulu',
    required: true,
  },
})

lukuvuosiSchema.index({ kouluId: 1, name: 1 }, { unique: true })

module.exports = mongoose.model('Lukuvuosi', lukuvuosiSchema)