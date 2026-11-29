/*
 * SensorOverlord model in JavaScript.
 *
 * A port of the R package's equations (R/utils.R, R/Sensor_Methods.R,
 * R/Spectra_Constructors.R, R/sensor_data.R) for the in-browser app. Each
 * function notes the R function it mirrors. The operations are written in the
 * same order as in R so that results agree to the last bit wherever the math
 * library allows; web/test/check_against_r.js compares them with R.
 *
 * Works as a browser global (window.SensorOverlord) and as a Node module.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SensorOverlord = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // Settings of the web app (inst/shinyApp/server/server_01_welcome.R) ------

  // Range of the measured parameter. `by` is the spacing of the error table.
  // For pH and ligand sensors the R app asks for 0.1, but error_df() for those
  // sensors does not pass `by` on, so its default of 0.01 is what R uses.
  var BOUNDS = {
    redox: { min: -400, max: -100, by: 0.1, tick: 20 },
    pH: { min: 1, max: 14, by: 0.01, tick: 1 },
    pLigand: { min: 1, max: 14, by: 0.01, tick: 1 }
  };

  // Default maximum tolerable inaccuracies (Figures 3 and 4 of the paper)
  var THRESHOLD_DEFAULTS = {
    redox: "1, 1.5, 2, 2.5, 3",
    pH: "0.01, 0.05, 0.1, 0.15, 0.2",
    pLigand: "0.01, 0.05, 0.1, 0.15, 0.2"
  };

  var TEMP = 295.15; // Kelvin, the default temperature of the R package

  // R helpers ----------------------------------------------------------------

  // seq(from, to, by), as seq.default computes it
  function seq(from, to, by) {
    var del = to - from;
    if (del === 0 && to === 0) return [to];
    var n = del / by;
    if (!isFinite(n)) throw new Error("invalid seq() arguments");
    if (n < 0) throw new Error("wrong sign in 'by' argument");
    var dd = Math.abs(del) / Math.max(Math.abs(to), Math.abs(from));
    if (dd < 100 * 2.220446049250313e-16) return [from];
    n = Math.trunc(n + 1e-10);
    var x = new Array(n + 1);
    for (var i = 0; i <= n; i++) {
      var v = from + i * by;
      x[i] = by > 0 ? Math.min(v, to) : Math.max(v, to);
    }
    return x;
  }

  // Error-free sum and product of two doubles (for mean())
  function twoSum(a, b) {
    var s = a + b;
    var bb = s - a;
    return [s, (a - (s - bb)) + (b - bb)];
  }
  function split(a) {
    var c = 134217729 * a; // 2^27 + 1
    var hi = c - (c - a);
    return [hi, a - hi];
  }
  function twoProd(a, b) {
    var p = a * b;
    var as = split(a), bs = split(b);
    var err = ((as[0] * bs[0] - p) + as[0] * bs[1] + as[1] * bs[0]) + as[1] * bs[1];
    return [p, err];
  }

  // mean(x). Where R has extended precision (long double: Intel/Linux,
  // Windows, webR) it sums in it and refines the result, which in practice
  // gives the correctly rounded mean; that is computed here with a
  // double-double sum. R on Apple Silicon has no long double and its mean()
  // can differ from this in the last bit.
  function mean(xs) {
    var n = xs.length;
    if (n === 0) return NaN;
    var hi = 0, lo = 0;
    for (var i = 0; i < n; i++) {
      var t = twoSum(hi, xs[i]);
      hi = t[0];
      lo += t[1];
    }
    var r = twoSum(hi, lo);
    hi = r[0]; lo = r[1];
    var q = hi / n;
    var p = twoProd(q, n);
    var rem = ((hi - p[0]) - p[1]) + lo;
    return q + rem / n;
  }

  function isNum(x) {
    return typeof x === "number" && !isNaN(x);
  }

  // Spectra ------------------------------------------------------------------

  // rescaleToRange(): each new x takes the y of the closest old x; on ties,
  // the old x that comes first wins.
  function rescaleToRange(newXs, oldXs, y) {
    var idx = [];
    var seen = new Set();
    for (var i = 0; i < oldXs.length; i++) {
      if (!seen.has(oldXs[i])) { seen.add(oldXs[i]); idx.push(i); }
    }
    idx.sort(function (a, b) { return oldXs[a] - oldXs[b] || a - b; });
    var sorted = idx.map(function (i) { return oldXs[i]; });
    var n = sorted.length;
    var out = new Array(newXs.length);
    var j = 0; // number of sorted xs <= x (newXs are increasing here, but
    // fall back to a binary search if they are not)
    for (var k = 0; k < newXs.length; k++) {
      var x = newXs[k];
      if (k > 0 && x < newXs[k - 1]) j = 0;
      while (j < n && sorted[j] <= x) j++;
      var below = Math.max(j, 1) - 1;
      var above = Math.min(j + 1, n) - 1;
      var dBelow = Math.abs(sorted[below] - x);
      var dAbove = Math.abs(sorted[above] - x);
      var iBelow = idx[below], iAbove = idx[above];
      var pick = (dAbove < dBelow || (dAbove === dBelow && iAbove < iBelow)) ? iAbove : iBelow;
      out[k] = y[pick];
    }
    return out;
  }

  // spectraMatrixFromValues(): put both states on one 0.1 nm grid
  function spectraFromValues(lambdasMin, valuesMin, lambdasMax, valuesMax) {
    lambdasMin = lambdasMin.filter(isNum);
    valuesMin = valuesMin.filter(isNum);
    lambdasMax = lambdasMax.filter(isNum);
    valuesMax = valuesMax.filter(isNum);
    if (!lambdasMin.length || !lambdasMax.length) throw new Error("The spectra have no wavelengths.");
    var start = Math.max(Math.min.apply(null, lambdasMin), Math.min.apply(null, lambdasMax));
    var end = Math.min(Math.max.apply(null, lambdasMin), Math.max.apply(null, lambdasMax));
    if (!(end > start)) throw new Error("The two states' spectra do not share any wavelengths.");
    var range = seq(start, end, 0.1);
    return {
      lambdas: range,
      min: rescaleToRange(range, lambdasMin, valuesMin),
      max: rescaleToRange(range, lambdasMax, valuesMax)
    };
  }

  // fraction_deprot()
  function fractionDeprot(pH, pKa) {
    return Math.pow(10, pH - pKa) / (1 + Math.pow(10, pH - pKa));
  }

  // adjustSpectra(): correct for incomplete protonation or binding
  function adjustSpectra(spectra, fMax, fMin) {
    var n = spectra.lambdas.length;
    var aMin = new Array(n), aMax = new Array(n);
    for (var i = 0; i < n; i++) {
      var vmax = spectra.max[i], vmin = spectra.min[i];
      aMin[i] = ((vmax / fMax) - (vmin / fMin)) /
        (((1 - fMax) / fMax) - ((1 - fMin) / fMin));
      aMax[i] = ((vmax / (1 - fMax)) - (vmin / (1 - fMin))) /
        ((fMax / (1 - fMax)) - ((fMin / (1 - fMin))));
    }
    return { lambdas: spectra.lambdas, min: aMin, max: aMax };
  }

  // getSensorSpectra(): spectra of a bundled sensor (an entry of sensors.json)
  function sensorSpectra(entry, corrected) {
    if (corrected === undefined) corrected = true;
    var spectra = spectraFromValues(entry.min.lambda, entry.min.value,
                                    entry.max.lambda, entry.max.value);
    if (corrected && (entry.type === "pH" || entry.type === "pLigand")) {
      spectra = adjustSpectra(spectra,
        fractionDeprot(entry.correctionHigh, entry.midpoint),
        fractionDeprot(entry.correctionLow, entry.midpoint));
    }
    return spectra;
  }

  // newSensorFromSpectra(): Rmin, Rmax and delta from two wavelength bands
  function sensorFromSpectra(spectra, band1, band2) {
    var in1 = [], in2 = [];
    for (var i = 0; i < spectra.lambdas.length; i++) {
      var l = spectra.lambdas[i];
      if (l >= band1[0] && l <= band1[1]) in1.push(i);
      if (l >= band2[0] && l <= band2[1]) in2.push(i);
    }
    var pick = function (v, idx) { return idx.map(function (i) { return v[i]; }); };
    var delta = mean(pick(spectra.max, in2)) / mean(pick(spectra.min, in2));
    var Rmin = mean(pick(spectra.min, in1)) / mean(pick(spectra.min, in2));
    var Rmax = mean(pick(spectra.max, in1)) / mean(pick(spectra.max, in2));
    if (Rmin > Rmax) { var t = Rmin; Rmin = Rmax; Rmax = t; }
    return { Rmin: Rmin, Rmax: Rmax, delta: delta };
  }

  // Equations (R/utils.R) ----------------------------------------------------

  function E(R, s, e0, temp) {
    return e0 - (8.315 * temp) / (2 * 96.48104) *
      Math.log((s.delta * (s.Rmax - R)) / (R - s.Rmin));
  }
  function R_of_E(Ev, s, e0, temp) {
    return (s.Rmin * Math.exp(((e0 - Ev) * 2 * 96.48104) / (8.315 * temp)) + s.delta * s.Rmax) /
      (Math.exp(((e0 - Ev) * 2 * 96.48104) / (8.315 * temp)) + s.delta);
  }
  function pH(R, s, pKa) {
    return pKa - Math.log10(s.delta) + Math.log10((R - s.Rmin) / (s.Rmax - R));
  }
  function R_of_pH(pHv, s, pKa) {
    var B = Math.pow(10, pKa - pHv) / s.delta;
    return (s.Rmax + B * s.Rmin) / (B + 1);
  }

  // A sensor is {type, Rmin, Rmax, delta, midpoint}; type is "redox", "pH",
  // "pLigand" or "other".
  function paramOfR(sensor) {
    if (sensor.type === "redox") return function (R) { return E(R, sensor, sensor.midpoint, TEMP); };
    return function (R) { return pH(R, sensor, sensor.midpoint); };
  }
  function ROfParam(sensor) {
    if (sensor.type === "redox") return function (p) { return R_of_E(p, sensor, sensor.midpoint, TEMP); };
    return function (p) { return R_of_pH(p, sensor, sensor.midpoint); };
  }

  // error_df() for one sensor and one inaccuracy (Error_general()): the error
  // in the parameter when R is off by +/- inaccuracy * R
  function errorTable(sensor, inaccuracy) {
    var b = BOUNDS[sensor.type];
    if (!b) throw new Error("Error tables need a redox, pH or ligand sensor.");
    var params = seq(b.min, b.max, b.by);
    var toR = ROfParam(sensor), fromR = paramOfR(sensor);
    var n = params.length;
    var error = new Float64Array(n);
    for (var i = 0; i < n; i++) {
      var p = params[i];
      var R = toR(p);
      var larger = fromR(R + inaccuracy * R);
      if (isNaN(larger)) larger = Infinity;
      var smaller = fromR(R - inaccuracy * R);
      if (isNaN(smaller)) smaller = Infinity;
      error[i] = Math.max(Math.abs(p - larger), Math.abs(p - smaller));
    }
    return { param: params, error: error };
  }

  // create_ranges_multiple() for one sensor and one inaccuracy: the smallest
  // and largest parameter values whose error is within each threshold
  function ranges(table, thresholds) {
    return thresholds.map(function (thresh) {
      var lo = Infinity, hi = -Infinity;
      for (var i = 0; i < table.param.length; i++) {
        if (table.error[i] <= thresh) {
          var p = table.param[i];
          if (p < lo) lo = p;
          if (p > hi) hi = p;
        }
      }
      return { threshold: thresh, min: isFinite(lo) ? lo : null, max: isFinite(hi) ? hi : null };
    });
  }

  // Plots of a sensor's response (R/Sensor_Methods.R) ------------------------

  // getR(): ratios from Rmin to Rmax, finer near the edges
  function getR(sensor, by, edgeBy) {
    by = by || 0.01; edgeBy = edgeBy || 100;
    var lo = Math.min(sensor.Rmin, sensor.Rmax), hi = Math.max(sensor.Rmin, sensor.Rmax);
    return seq(lo, lo + by, by / edgeBy)
      .concat(hi - 2 * by >= lo + 2 * by ? seq(lo + 2 * by, hi - 2 * by, by) : [])
      .concat(seq(hi - by, hi, by / edgeBy));
  }
  // getFractionMax()
  function fractionMax(sensor, R) {
    return (R - sensor.Rmin) / ((R - sensor.Rmin) + sensor.delta * (sensor.Rmax - R));
  }
  // getProperty()
  function property(sensor, R) {
    if (sensor.type === "redox") {
      return sensor.midpoint - (8.315 * TEMP) / (2 * 96.48104) *
        Math.log((sensor.delta * sensor.Rmax - sensor.delta * R) / (R - sensor.Rmin));
    }
    if (sensor.type === "pH" || sensor.type === "pLigand") return pH(R, sensor, sensor.midpoint);
    return fractionMax(sensor, R);
  }

  // threshold_colours(): green (strictest) to red, by rank
  function thresholdColours(n) {
    var rdylgn8 = ["#1A9850", "#66BD63", "#A6D96A", "#D9EF8B",
                   "#FEE08B", "#FDAE61", "#F46D43", "#D73027"];
    var rdylgn11 = ["#006837", "#1A9850", "#66BD63", "#A6D96A", "#D9EF8B", "#FFFFBF",
                    "#FEE08B", "#FDAE61", "#F46D43", "#D73027", "#A50026"];
    if (n <= 8) return rdylgn8.slice(0, n);
    if (n <= 11) return rdylgn11.slice(0, n);
    // grDevices::colorRampPalette(rdylgn11)(n): linear interpolation in RGB
    var rgb = rdylgn11.map(function (h) {
      return [1, 3, 5].map(function (i) { return parseInt(h.substr(i, 2), 16); });
    });
    var out = [];
    for (var k = 0; k < n; k++) {
      var pos = k * (rgb.length - 1) / (n - 1);
      var i = Math.min(Math.floor(pos), rgb.length - 2), f = pos - i;
      out.push("#" + [0, 1, 2].map(function (c) {
        var v = Math.round(rgb[i][c] + f * (rgb[i + 1][c] - rgb[i][c]));
        return (v < 16 ? "0" : "") + v.toString(16).toUpperCase();
      }).join(""));
    }
    return out;
  }

  return {
    BOUNDS: BOUNDS,
    THRESHOLD_DEFAULTS: THRESHOLD_DEFAULTS,
    TEMP: TEMP,
    seq: seq,
    mean: mean,
    rescaleToRange: rescaleToRange,
    spectraFromValues: spectraFromValues,
    fractionDeprot: fractionDeprot,
    adjustSpectra: adjustSpectra,
    sensorSpectra: sensorSpectra,
    sensorFromSpectra: sensorFromSpectra,
    E: E, R_of_E: R_of_E, pH: pH, R_of_pH: R_of_pH,
    errorTable: errorTable,
    ranges: ranges,
    getR: getR,
    fractionMax: fractionMax,
    property: property,
    thresholdColours: thresholdColours
  };
});
