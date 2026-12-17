/**
 * MIZAN ERP — Currently Supported ISO-4217 Currency Catalog (CON-13 Global-Neutral)
 *
 * Strictly forbids defaulting or guessing currency scale. Every currency accepted during
 * onboarding MUST exist in this curated ISO-4217 catalog with its verified minor unit
 * scale (0, 2, or 3). This represents MIZAN's currently supported currency subset (not
 * every global ISO-4217 territory code); additional active ISO-4217 currencies may be
 * added forward-only after verifying their exact minor unit scale.
 */

export interface Iso4217CurrencySpec {
  readonly code: string;
  readonly name: string;
  readonly symbol: string;
  readonly minorUnitScale: 0 | 2 | 3;
}

const ISO_4217_LIST: readonly Iso4217CurrencySpec[] = [
  // 0-decimal currencies
  { code: "JPY", name: "Japanese Yen", symbol: "¥", minorUnitScale: 0 },
  { code: "KRW", name: "South Korean Won", symbol: "₩", minorUnitScale: 0 },
  { code: "VND", name: "Vietnamese Dong", symbol: "₫", minorUnitScale: 0 },
  { code: "CLP", name: "Chilean Peso", symbol: "$", minorUnitScale: 0 },
  { code: "ISK", name: "Icelandic Krona", symbol: "kr", minorUnitScale: 0 },
  { code: "XAF", name: "Central African CFA Franc", symbol: "FCFA", minorUnitScale: 0 },
  { code: "XOF", name: "West African CFA Franc", symbol: "CFA", minorUnitScale: 0 },
  { code: "UGX", name: "Ugandan Shilling", symbol: "USh", minorUnitScale: 0 },
  { code: "PYG", name: "Paraguayan Guarani", symbol: "₲", minorUnitScale: 0 },
  { code: "RWF", name: "Rwandan Franc", symbol: "RF", minorUnitScale: 0 },
  { code: "DJF", name: "Djiboutian Franc", symbol: "Fdj", minorUnitScale: 0 },
  { code: "GNF", name: "Guinean Franc", symbol: "FG", minorUnitScale: 0 },
  { code: "XPF", name: "CFP Franc", symbol: "₣", minorUnitScale: 0 },
  { code: "BIF", name: "Burundian Franc", symbol: "FBu", minorUnitScale: 0 },
  { code: "KMF", name: "Comorian Franc", symbol: "CF", minorUnitScale: 0 },
  { code: "VUV", name: "Vanuatu Vatu", symbol: "VT", minorUnitScale: 0 },

  // 3-decimal currencies
  { code: "KWD", name: "Kuwaiti Dinar", symbol: "د.ك", minorUnitScale: 3 },
  { code: "BHD", name: "Bahraini Dinar", symbol: ".د.ب", minorUnitScale: 3 },
  { code: "OMR", name: "Omani Rial", symbol: "ر.ع.", minorUnitScale: 3 },
  { code: "JOD", name: "Jordanian Dinar", symbol: "د.ا", minorUnitScale: 3 },
  { code: "TND", name: "Tunisian Dinar", symbol: "د.ت", minorUnitScale: 3 },
  { code: "LYD", name: "Libyan Dinar", symbol: "ل.د", minorUnitScale: 3 },
  { code: "IQD", name: "Iraqi Dinar", symbol: "ع.د", minorUnitScale: 3 },

  // 2-decimal currencies
  { code: "USD", name: "US Dollar", symbol: "$", minorUnitScale: 2 },
  { code: "EUR", name: "Euro", symbol: "€", minorUnitScale: 2 },
  { code: "GBP", name: "Pound Sterling", symbol: "£", minorUnitScale: 2 },
  { code: "SAR", name: "Saudi Riyal", symbol: "ر.س", minorUnitScale: 2 },
  { code: "YER", name: "Yemeni Rial", symbol: "ر.ي", minorUnitScale: 2 },
  { code: "AED", name: "UAE Dirham", symbol: "د.إ", minorUnitScale: 2 },
  { code: "EGP", name: "Egyptian Pound", symbol: "ج.م", minorUnitScale: 2 },
  { code: "QAR", name: "Qatari Riyal", symbol: "ر.ق", minorUnitScale: 2 },
  { code: "MAD", name: "Moroccan Dirham", symbol: "د.م.", minorUnitScale: 2 },
  { code: "DZD", name: "Algerian Dinar", symbol: "د.ج", minorUnitScale: 2 },
  { code: "SDG", name: "Sudanese Pound", symbol: "ج.س", minorUnitScale: 2 },
  { code: "SYP", name: "Syrian Pound", symbol: "ل.س", minorUnitScale: 2 },
  { code: "LBP", name: "Lebanese Pound", symbol: "ل.ل", minorUnitScale: 2 },
  { code: "TRY", name: "Turkish Lira", symbol: "₺", minorUnitScale: 2 },
  { code: "CHF", name: "Swiss Franc", symbol: "CHF", minorUnitScale: 2 },
  { code: "CAD", name: "Canadian Dollar", symbol: "C$", minorUnitScale: 2 },
  { code: "AUD", name: "Australian Dollar", symbol: "A$", minorUnitScale: 2 },
  { code: "NZD", name: "New Zealand Dollar", symbol: "NZ$", minorUnitScale: 2 },
  { code: "CNY", name: "Chinese Yuan", symbol: "¥", minorUnitScale: 2 },
  { code: "HKD", name: "Hong Kong Dollar", symbol: "HK$", minorUnitScale: 2 },
  { code: "SGD", name: "Singapore Dollar", symbol: "S$", minorUnitScale: 2 },
  { code: "INR", name: "Indian Rupee", symbol: "₹", minorUnitScale: 2 },
  { code: "PKR", name: "Pakistani Rupee", symbol: "₨", minorUnitScale: 2 },
  { code: "IDR", name: "Indonesian Rupiah", symbol: "Rp", minorUnitScale: 2 },
  { code: "MYR", name: "Malaysian Ringgit", symbol: "RM", minorUnitScale: 2 },
  { code: "THB", name: "Thai Baht", symbol: "฿", minorUnitScale: 2 },
  { code: "PHP", name: "Philippine Peso", symbol: "₱", minorUnitScale: 2 },
  { code: "BRL", name: "Brazilian Real", symbol: "R$", minorUnitScale: 2 },
  { code: "MXN", name: "Mexican Peso", symbol: "MX$", minorUnitScale: 2 },
  { code: "ZAR", name: "South African Rand", symbol: "R", minorUnitScale: 2 },
  { code: "NGN", name: "Nigerian Naira", symbol: "₦", minorUnitScale: 2 },
  { code: "KES", name: "Kenyan Shilling", symbol: "KSh", minorUnitScale: 2 },
  { code: "SEK", name: "Swedish Krona", symbol: "kr", minorUnitScale: 2 },
  { code: "NOK", name: "Norwegian Krone", symbol: "kr", minorUnitScale: 2 },
  { code: "DKK", name: "Danish Krone", symbol: "kr", minorUnitScale: 2 },
  { code: "PLN", name: "Polish Zloty", symbol: "zł", minorUnitScale: 2 },
  { code: "CZK", name: "Czech Koruna", symbol: "Kč", minorUnitScale: 2 },
  { code: "HUF", name: "Hungarian Forint", symbol: "Ft", minorUnitScale: 2 },
  { code: "RON", name: "Romanian Leu", symbol: "lei", minorUnitScale: 2 },
  { code: "UAH", name: "Ukrainian Hryvnia", symbol: "₴", minorUnitScale: 2 },
  { code: "ARS", name: "Argentine Peso", symbol: "$", minorUnitScale: 2 },
  { code: "COP", name: "Colombian Peso", symbol: "$", minorUnitScale: 2 },
  { code: "PEN", name: "Peruvian Sol", symbol: "S/", minorUnitScale: 2 },
  { code: "BDT", name: "Bangladeshi Taka", symbol: "৳", minorUnitScale: 2 },
  { code: "LKR", name: "Sri Lankan Rupee", symbol: "Rs", minorUnitScale: 2 },
  { code: "NPR", name: "Nepalese Rupee", symbol: "₨", minorUnitScale: 2 },
  { code: "ETB", name: "Ethiopian Birr", symbol: "Br", minorUnitScale: 2 },
  { code: "GHS", name: "Ghanaian Cedi", symbol: "₵", minorUnitScale: 2 },
  { code: "TZS", name: "Tanzanian Shilling", symbol: "TSh", minorUnitScale: 2 },
  { code: "ZMW", name: "Zambian Kwacha", symbol: "ZK", minorUnitScale: 2 },
  { code: "MUR", name: "Mauritian Rupee", symbol: "₨", minorUnitScale: 2 },
];

export const ISO_4217_CURRENCY_MAP: ReadonlyMap<string, Iso4217CurrencySpec> = new Map(
  ISO_4217_LIST.map((spec) => [spec.code, spec])
);

export const SUPPORTED_ISO_4217_CODES: readonly string[] = Object.freeze(
  ISO_4217_LIST.map((spec) => spec.code)
);

export function resolveIso4217Currency(rawCode: string): Iso4217CurrencySpec | null {
  const code = rawCode.trim().toUpperCase();
  return ISO_4217_CURRENCY_MAP.get(code) ?? null;
}
