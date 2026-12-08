// Shop details shown on the site.
// Empty values show a visible "[to be added]" placeholder until the real details are filled in.
export const SHOP = {
  name: 'Sofa Corner',
  tagline: 'Furniture & Furnishing',
  city: 'Namakkal',

  phone: '+91 94433 85420', // as shown on the site
  whatsapp: '919443385420', // digits with country code, no + or spaces
  contactPerson: { en: 'Gokul', ta: 'கோகுல்' },

  address: {
    en: '1a, Paramathi Road,\nNamakkal, Tamil Nadu',
    ta: '1a, பரமத்தி சாலை,\nநாமக்கல், தமிழ்நாடு',
  },
  hours: {
    en: 'Monday – Saturday: 9:30 am – 8:30 pm\nSunday: Closed',
    ta: 'திங்கள் – சனி: காலை 9:30 – இரவு 8:30\nஞாயிறு: விடுமுறை',
  },

  // Map pin from the shop's map listing (11.217847, 78.155891).
  mapEmbedUrl: 'https://maps.google.com/maps?q=11.217847,78.155891&z=17&output=embed',
  mapLink: 'https://maps.app.goo.gl/GeqoZbCEFTB7UWfu7',
};
