// Matter Temperature Measurement uses hundredths of a degree Celsius.

/** °F → Matter measuredValue (0.01 °C), or null when the reading is missing */
export function fahrenheitToMatter(fahrenheit: number | null | undefined): number | null {
    if (fahrenheit === null || fahrenheit === undefined || !Number.isFinite(fahrenheit)) {
        return null;
    }
    const celsius = (fahrenheit - 32) * (5 / 9);
    return Math.round(celsius * 100);
}
