/*
 * SensorOverlord web app: the page logic. The model is in sensoroverlord.js;
 * this file reads the inputs, runs the model and draws the plots (plotly.js).
 * It follows the Shiny app in inst/shinyApp/.
 */
(function () {
  "use strict";
  var SO = window.SensorOverlord;
  var SENSORS = window.SO_SENSORS;
  var $ = function (id) { return document.getElementById(id); };

  var TYPE_CHOICES = [["redox", "Redox"], ["pH", "pH"], ["pLigand", "Ligand binding"], ["other", "Other"]];
  var THRESHOLD_LABELS = {
    redox: "Maximum tolerable inaccuracy (mV)",
    pH: "Maximum tolerable inaccuracy (pH units)",
    pLigand: "Maximum tolerable inaccuracy (p[Ligand] units)"
  };
  var PLOT_CONFIG = { displaylogo: false, responsive: true,
    modeBarButtonsToRemove: ["select2d", "lasso2d", "toImage"] };
  var FONT = { family: '"Open Sans", "Helvetica Neue", Helvetica, Arial, sans-serif', size: 14, color: "#333" };

  var SENSOR_SELECT_READY = false; // inputs filled; plots can be drawn

  // State ------------------------------------------------------------------
  var state = {
    custom: null,          // the custom sensor: {source: "upload"|"params", ...}
    uploadSpectra: null,   // spectra read from the last uploaded file
    lastType: "redox",     // sensor type whose thresholds are in the form
    spectraCache: {}
  };

  // Helpers -----------------------------------------------------------------
  function num(id) {
    var v = $(id).value.trim();
    return v === "" ? NaN : Number(v);
  }
  function round2(x) {
    return isFinite(x) ? String(Math.round(x * 100) / 100) : String(x);
  }
  function show(el, visible) { el.hidden = !visible; }
  function fileStem(name) {
    var s = String(name || "").replace(/[^A-Za-z0-9.-]+/g, "_").replace(/^_+|_+$/g, "");
    return s || "sensor";
  }
  // Like R's format(x, trim = TRUE): one number of decimals for all values
  function formatThresholds(xs) {
    var decimals = 0;
    xs.forEach(function (x) {
      var s = Number(x.toPrecision(7)).toString();
      var m = s.match(/\.(\d+)$/);
      if (m) decimals = Math.max(decimals, m[1].length);
    });
    return xs.map(function (x) { return x.toFixed(decimals); });
  }
  function parseThresholds(text) {
    return text.split(",").map(function (s) { return s.trim() === "" ? NaN : Number(s); })
      .filter(isFinite).sort(function (a, b) { return a - b; });
  }
  function paramLabel(sensor) {
    if (sensor.type === "redox") return "E (mV)";
    if (sensor.type === "pH") return "pH";
    if (sensor.type === "pLigand") return "p[" + (sensor.ligand || "ligand") + "]";
    return "Fraction in max state";
  }
  // A message shown in place of a plot. The plot is hidden rather than
  // destroyed, since plotly may still be laying it out.
  function messageFor(el) {
    var m = el.nextElementSibling;
    if (!m || !m.classList.contains("so-message")) {
      m = document.createElement("div");
      m.className = "so-message";
      el.parentNode.insertBefore(m, el.nextSibling);
    }
    return m;
  }
  function message(el, html) {
    show(el, false);
    var m = messageFor(el);
    m.innerHTML = html;
    show(m, !!html);
  }
  function clearMessage(el) {
    show(messageFor(el), false);
    show(el, true);
  }

  // Page content and navigation ---------------------------------------------
  document.querySelectorAll("[data-content]").forEach(function (el) {
    el.innerHTML = window.SO_CONTENT[el.getAttribute("data-content")] || "";
  });

  function showTab() {
    var hash = location.hash.replace("#", "") || "home";
    var tab = hash === "custom" ? "analysis" : (["home", "analysis", "more"].indexOf(hash) >= 0 ? hash : "home");
    document.querySelectorAll(".so-tab").forEach(function (s) { show(s, s.id === "tab-" + tab); });
    document.querySelectorAll("[data-tab]").forEach(function (a) {
      a.parentNode.classList.toggle("active", a.getAttribute("data-tab") === tab);
    });
    $("nav-links").classList.remove("in");
    // Plots drawn while the tab was hidden had no width; draw them again
    if (tab === "analysis" && SENSOR_SELECT_READY) {
      update();
      document.querySelectorAll(".so-plot").forEach(function (el) {
        if (el.data && !el.hidden) {
          Plotly.Plots.resize(el).then(function () { if (el.id === "range") fitRedoxTicks(el); });
        }
      });
    }
    if (hash === "custom") $("custom").scrollIntoView();
  }
  window.addEventListener("hashchange", showTab);
  $("nav-toggle").addEventListener("click", function () {
    var open = $("nav-links").classList.toggle("in");
    this.setAttribute("aria-expanded", String(open));
  });
  document.querySelectorAll("[data-subtab]").forEach(function (a) {
    a.addEventListener("click", function (e) {
      e.preventDefault();
      var which = a.getAttribute("data-subtab");
      document.querySelectorAll("[data-subtab]").forEach(function (b) {
        b.parentNode.classList.toggle("active", b === a);
      });
      document.querySelectorAll("[data-subtab-panel]").forEach(function (p) {
        show(p, p.getAttribute("data-subtab-panel") === which);
      });
    });
  });

  // Inputs ------------------------------------------------------------------
  function fillSensorSelect() {
    var sel = $("sensor");
    var groups = [["Custom", null], ["Redox", "redox"], ["pH", "pH"], ["Ligand binding", "pLigand"]];
    groups.forEach(function (g) {
      var og = document.createElement("optgroup");
      og.label = g[0];
      if (g[1] === null) {
        og.appendChild(new Option("Custom", "Custom"));
      } else {
        SENSORS.filter(function (s) { return s.inApp && s.type === g[1]; }).forEach(function (s) {
          og.appendChild(new Option(s.name, s.name));
        });
      }
      sel.appendChild(og);
    });
    // The first redox sensor, as in the Shiny app
    sel.value = SENSORS.filter(function (s) { return s.inApp && s.type === "redox"; })[0].name;
  }
  function fillTypeRadios() {
    document.querySelectorAll("[data-type-radios]").forEach(function (box) {
      var name = box.getAttribute("data-type-radios");
      box.innerHTML = TYPE_CHOICES.map(function (c, i) {
        return '<div class="radio"><label><input type="radio" name="' + name + '" value="' + c[0] + '"' +
          (i === 0 ? " checked" : "") + "> " + c[1] + "</label></div>";
      }).join("");
    });
  }
  function radioValue(name) {
    return document.querySelector('input[name="' + name + '"]:checked').value;
  }
  function bundledEntry(name) {
    return SENSORS.filter(function (s) { return s.name === name; })[0];
  }

  // Refill the thresholds (and their units) when the sensor type changes;
  // thresholds the user typed are kept while comparing sensors of one type.
  function setThresholdsFor(type) {
    if (!SO.THRESHOLD_DEFAULTS[type] || type === state.lastType) return;
    $("acc").value = SO.THRESHOLD_DEFAULTS[type];
    $("acc-label").textContent = THRESHOLD_LABELS[type];
    state.lastType = type;
  }

  function onSensorSelected() {
    var entry = bundledEntry($("sensor").value);
    if (entry) {
      $("lambda1").value = entry.lambda1;
      $("lambda2").value = entry.lambda2;
      $("lambda1_size").value = entry.band1;
      $("lambda2_size").value = entry.band2;
      setThresholdsFor(entry.type);
    } else if (state.custom) {
      setThresholdsFor(state.custom.type);
    }
    update();
  }

  // Sensor from the current inputs ----------------------------------------

  function bands() {
    var l1 = num("lambda1"), l2 = num("lambda2"), s1 = num("lambda1_size"), s2 = num("lambda2_size");
    if (![l1, l2, s1, s2].every(isFinite)) throw new Error("Please enter both wavelengths and band sizes.");
    return [[l1 - s1 / 2, l1 + s1 / 2], [l2 - s2 / 2, l2 + s2 / 2]];
  }

  // Rmin, Rmax and delta from spectra, checking that the bands are covered
  function sensorFromSpectra(spectra) {
    var b = bands();
    var lo = Math.min.apply(null, spectra.lambdas), hi = Math.max.apply(null, spectra.lambdas);
    if (b[0][0] < lo || b[1][0] < lo || b[0][1] > hi || b[1][1] > hi) {
      throw new Error("Cannot make sensor at given wavelengths. The given spectra is only defined from " +
        Math.ceil(lo) + " to " + Math.floor(hi) + ", but you are requesting analysis of R values taken at [" +
        b[0][0] + ", " + b[0][1] + "] / [" + b[1][0] + ", " + b[1][1] + "]. " +
        "Please redefine your query wavelengths.");
    }
    return SO.sensorFromSpectra(spectra, b[0], b[1]);
  }

  function currentSensor() {
    var name = $("sensor").value;
    var entry = bundledEntry(name);
    var sensor;
    if (entry) {
      if (!state.spectraCache[name]) state.spectraCache[name] = SO.sensorSpectra(entry, true);
      sensor = sensorFromSpectra(state.spectraCache[name]);
      sensor.type = entry.type;
      sensor.midpoint = entry.midpoint;
      sensor.ligand = entry.ligand;
      sensor.name = name;
    } else {
      var c = state.custom;
      if (!c) return null;
      sensor = c.source === "upload" ? sensorFromSpectra(state.uploadSpectra)
        : { Rmin: c.Rmin, Rmax: c.Rmax, delta: c.delta };
      sensor.type = c.type; sensor.midpoint = c.midpoint; sensor.ligand = "ligand"; sensor.name = c.name;
    }
    if (![sensor.Rmin, sensor.Rmax, sensor.delta].every(isFinite)) {
      throw new Error("The wavelength bands do not give finite ratios for this sensor. Please check the wavelengths.");
    }
    return sensor;
  }

  // Plots --------------------------------------------------------------------

  function axis(title, extra) {
    var a = { title: { text: title }, showline: true, linecolor: "#000", ticks: "outside",
      showgrid: false, zeroline: false, automargin: true };
    for (var k in extra) a[k] = extra[k];
    return a;
  }

  // Tall enough for the colour key: 260 px for five thresholds
  function rangeHeight(n) {
    return 260 + 18 * Math.max(0, n - 5);
  }

  function drawRange(sensor, ranges, thresholds) {
    var el = $("range");
    var b = SO.BOUNDS[sensor.type];
    var labels = formatThresholds(thresholds);
    var colours = SO.thresholdColours(thresholds.length);
    var byThreshold = {};
    ranges.forEach(function (r) { byThreshold[r.threshold] = r; });
    var traces = [];
    // Widest (largest threshold) first, so stricter ranges are drawn on top
    for (var i = thresholds.length - 1; i >= 0; i--) {
      var r = byThreshold[thresholds[i]];
      var has = r && r.min !== null;
      // A threshold that no range reaches gets a zero-width bar, so that it
      // keeps its entry in the colour key (as in the R app)
      traces.push({
        type: "bar", orientation: "h", name: labels[i], y: [sensor.name],
        x: has ? [r.max - r.min] : [0], base: has ? [r.min] : [b.min], width: 0.55,
        marker: { color: colours[i] },
        hoverinfo: has ? undefined : "skip",
        hovertemplate: has ? (labels[i] + ": " + round2(r.min) + " to " + round2(r.max) + "<extra></extra>") : undefined
      });
    }
    var legendTitle = sensor.type === "redox" ? "Max. tolerable<br>inaccuracy (mV)"
      : sensor.type === "pH" ? "Max. tolerable<br>pH inaccuracy"
      : "Max. tolerable<br>p[" + sensor.ligand + "] inaccuracy";
    var xTitle = sensor.type === "redox" ? "Glutathione Redox Potential (mV)" : paramLabel(sensor);
    clearMessage(el);
    // On narrow screens the sensor name goes above the plot, the colour key
    // below it, and redox ticks are 50 mV apart (as in the R downloads)
    var narrow = el.clientWidth > 0 && el.clientWidth < 600;
    var layout = {
      barmode: "overlay", font: FONT, height: rangeHeight(thresholds.length),
      margin: { t: 10, r: 10, b: 50, l: 10 }, plot_bgcolor: "#fff", paper_bgcolor: "#fff",
      xaxis: axis(xTitle, { range: [b.min, b.max], tick0: b.min, fixedrange: true,
        dtick: narrow && sensor.type === "redox" ? 50 : b.tick }),
      yaxis: axis("", { type: "category", tickfont: { size: 16 }, fixedrange: true }),
      legend: { title: { text: legendTitle, font: { size: 13 } }, font: { size: 12 },
        traceorder: "normal", tracegroupgap: 0, y: 1, yanchor: "top" },
      showlegend: true
    };
    if (narrow) {
      layout.title = { text: sensor.name, font: { size: 16 }, x: 0.5, y: 0.98, yanchor: "top" };
      layout.margin.t = 40;
      layout.yaxis.showticklabels = false;
      layout.legend = { title: { text: legendTitle.replace("<br>", " "), side: "top", font: { size: 13 } },
        font: { size: 12 }, orientation: "h", traceorder: "normal",
        x: 0, xanchor: "left", yref: "container", y: 0, yanchor: "bottom" };
      var keyHeight = 26 + 22 * Math.ceil(thresholds.length / 4);
      layout.margin.b = 64 + keyHeight;
      layout.height = 200 + keyHeight;
    }
    // Give the box the plot's height. Otherwise a resize while the tab is
    // hidden (e.g. opening Main Analysis from Home) can leave the plot at
    // height 100% of a box with no height, and the plot below covers it.
    el.style.height = layout.height + "px";
    el._soType = sensor.type;
    Plotly.react(el, traces, layout, PLOT_CONFIG).then(function () { fitRedoxTicks(el); });
  }

  // Redox ticks every 20 mV need about 36 px each. Where the plot area is
  // narrower than that (e.g. windows of 1280 px), Plotly would tilt the labels,
  // so use 50 mV ticks instead, as in the narrow layout. Skipped while the plot
  // is hidden (no width yet); run again after the tab is shown.
  function fitRedoxTicks(el) {
    var size = el._fullLayout && el._fullLayout._size;
    if (el._soType !== "redox" || !size || el.clientWidth === 0) return;
    var dtick = size.w < 540 ? 50 : SO.BOUNDS.redox.tick;
    if (el.layout.xaxis.dtick !== dtick) Plotly.relayout(el, { "xaxis.dtick": dtick });
  }

  function drawInaccuracy(sensor, table) {
    var el = $("phasePlot");
    var label = paramLabel(sensor), short = sensor.type === "redox" ? "E" : label;
    var x = [], y = [], text = [];
    for (var i = 0; i < table.param.length; i++) {
      if (isFinite(table.param[i]) && isFinite(table.error[i])) {
        x.push(table.param[i]); y.push(table.error[i]);
        text.push(short + ": " + round2(table.param[i]) + "<br>Inaccuracy: " + round2(table.error[i]));
      }
    }
    if (!y.length) return message(el, "This sensor cannot measure any value at this imprecision.");
    var minErr = Math.min.apply(null, y);
    clearMessage(el);
    Plotly.react(el, [{ type: "scatter", mode: "lines", x: x, y: y, text: text, hoverinfo: "text",
      line: { color: "#1f77b4", width: 2 } }], {
      font: { family: FONT.family, size: 15, color: FONT.color },
      margin: { t: 25, r: 10, b: 40, l: 60 }, hovermode: "closest",
      xaxis: { title: { text: label, font: { size: 18 } }, automargin: true },
      yaxis: { title: { text: "Inaccuracy", font: { size: 18 } }, range: [0, minErr * 5], automargin: true }
    }, PLOT_CONFIG);
  }

  function drawResponse(sensor) {
    var R = SO.getR(sensor);
    var frac = R.map(function (r) { return SO.fractionMax(sensor, r); });
    var value = R.map(function (r) { return SO.property(sensor, r); });
    var fracLabel = sensor.type === "redox" ? "Fraction Oxidized (OXD)"
      : sensor.type === "pH" ? "Fraction Deprotonated" : "Fraction in Max State";
    var layout = function (yTitle) {
      return { font: FONT, margin: { t: 10, r: 10, b: 50, l: 10 }, showlegend: false,
        xaxis: axis("R", {}), yaxis: axis(yTitle, {}) };
    };
    var line = { color: "#000", width: 1.5 };
    Plotly.react($("plotFraction"), [{ type: "scatter", mode: "lines", x: R, y: frac, line: line }],
      layout(fracLabel), PLOT_CONFIG);
    Plotly.react($("plotValue"), [{ type: "scatter", mode: "lines", x: R, y: value, line: line }],
      layout(paramLabel(sensor)), PLOT_CONFIG);
  }

  function drawTable(sensor) {
    var names = { redox: ["Rreduced", "Roxidized"], pH: ["Rprotonated", "Rdeprotonated"],
      pLigand: ["Rbound", "Runbound"], other: ["Rmin", "Rmax"] }[sensor.type];
    var midpoint = { redox: "E0' (mV)", pH: "pKa", pLigand: "pKd" }[sensor.type];
    var rows = [["Sensor", sensor.name], [names[0], round2(sensor.Rmin)], [names[1], round2(sensor.Rmax)],
      ["Dynamic Range", round2(sensor.Rmax / sensor.Rmin)], ["δ (delta)", round2(sensor.delta)]];
    if (midpoint) rows.push([midpoint, round2(sensor.midpoint)]);
    var table = $("sensor-table");
    table.innerHTML = "";
    rows.forEach(function (r) {
      var tr = table.insertRow();
      var th = document.createElement("th"); th.textContent = r[0]; tr.appendChild(th);
      tr.insertCell().textContent = r[1];
    });
  }

  // Analysis -------------------------------------------------------------------

  var current = null; // sensor shown, for the downloads
  // Shows an input problem instead of the plots, so that they never show the
  // results of earlier inputs
  function fail(text) {
    var err = $("analysis-error");
    err.textContent = text;
    show(err, true);
    message($("range"), "");
    message($("phasePlot"), "");
  }
  function update() {
    show($("analysis-error"), false);
    var sensor;
    try {
      sensor = currentSensor();
    } catch (e) {
      current = null;
      return fail(e.message);
    }
    if (!sensor) {
      current = null;
      $("sensor-summary").textContent = "";
      message($("range"), 'Define a custom sensor under <a href="#custom">Custom Sensor Input</a>, then click "Use This Sensor".');
      message($("phasePlot"), "");
      return;
    }
    current = sensor;
    var mid = SO.BOUNDS[sensor.type] ? " | Midpoint: " + round2(sensor.midpoint) : "";
    $("sensor-summary").textContent = "Rmin: " + round2(sensor.Rmin) + " | Rmax: " + round2(sensor.Rmax) +
      " | delta: " + round2(sensor.delta) + mid;
    drawTable(sensor);
    drawResponse(sensor);

    if (!SO.BOUNDS[sensor.type]) {
      message($("range"), "Suitable ranges need a redox, pH or ligand-binding sensor with a midpoint.");
      message($("phasePlot"), "");
      return;
    }
    var relErr = num("relErr");
    if (!(relErr >= 0)) return fail("Please enter a relative microscopy imprecision of 0 or more.");
    var thresholds = parseThresholds($("acc").value).filter(function (t, i, a) { return a.indexOf(t) === i; });
    if (!thresholds.length) return fail("Please enter at least one maximum tolerable inaccuracy.");
    var table = SO.errorTable(sensor, relErr);
    drawRange(sensor, SO.ranges(table, thresholds), thresholds);
    drawInaccuracy(sensor, table);
  }

  var pending = null;
  function scheduleUpdate() {
    if (pending) cancelAnimationFrame(pending);
    pending = requestAnimationFrame(function () { pending = null; update(); });
  }

  // Custom sensors -------------------------------------------------------------

  function useCustom(custom) {
    state.custom = custom;
    $("sensor").value = "Custom";
    setThresholdsFor(custom.type);
    update();
    location.hash = "analysis";
    window.scrollTo(0, 0);
  }

  function parseSpectraCsv(text) {
    var cols = [[], [], [], []];
    text.replace(/^﻿/, "").split(/\r?\n/).forEach(function (line) {
      if (!line.trim()) return;
      var cells = line.split(/[,;\t]/);
      for (var j = 0; j < 4; j++) {
        var c = (cells[j] || "").trim().replace(/^"|"$/g, "");
        cols[j].push(c === "" ? NaN : Number(c));
      }
    });
    var clean = cols.map(function (c) { return c.filter(function (v) { return !isNaN(v); }); });
    if (clean.some(function (c) { return c.length < 2; })) {
      throw new Error("The file needs four numeric columns: wavelength and intensity of the minimum state, then of the maximum state.");
    }
    if (clean[0].length !== clean[1].length || clean[2].length !== clean[3].length) {
      throw new Error("Each state needs as many intensities as wavelengths.");
    }
    return SO.spectraFromValues(clean[0], clean[1], clean[2], clean[3]);
  }

  $("use-upload").addEventListener("click", function () {
    var errEl = $("upload-error");
    show(errEl, false);
    var file = $("customSpectra").files[0];
    if (!file) { errEl.textContent = "Please choose a spectra file first."; show(errEl, true); return; }
    file.text().then(function (text) {
      var spectra = parseSpectraCsv(text);
      var type = radioValue("sensorType");
      var midpoint = num("midpoint");
      if (type !== "other" && !isFinite(midpoint)) throw new Error("Please enter the sensor's midpoint.");
      sensorFromSpectra(spectra); // check the wavelengths before switching
      state.uploadSpectra = spectra;
      useCustom({ source: "upload", type: type, midpoint: midpoint, name: $("sensorName").value || "My Sensor" });
    }).catch(function (e) { errEl.textContent = e.message; show(errEl, true); });
  });

  $("use-custom-input").addEventListener("click", function () {
    var errEl = $("params-error");
    show(errEl, false);
    var Rmin = num("Rmin"), Rmax = num("Rmax"), delta = num("delta"), midpoint = num("midpoint2");
    var type = radioValue("sensorType2");
    var problem = ![Rmin, Rmax, delta].every(isFinite) ? "Please enter Rmin, Rmax and delta."
      : (Rmin < 0 || Rmax < 0 || delta <= 0) ? "Rmin and Rmax must be positive, and delta greater than 0."
      : Rmin >= Rmax ? "Rmin must be smaller than Rmax."
      : (type !== "other" && !isFinite(midpoint)) ? "Please enter the sensor's midpoint." : null;
    if (problem) { errEl.textContent = problem; show(errEl, true); return; }
    useCustom({ source: "params", type: type, Rmin: Rmin, Rmax: Rmax, delta: delta, midpoint: midpoint,
      name: $("sensorName2").value || "My Sensor" });
  });

  // Downloads --------------------------------------------------------------------

  document.querySelectorAll("[data-download]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var which = btn.getAttribute("data-download"), fmt = btn.getAttribute("data-format");
      var el = $(which);
      if (!el.data || el.hidden || !current) return;
      var size = which === "range"
        ? { width: 960, height: rangeHeight(el.data.length) + 40, suffix: "_range" }
        : { width: 800, height: 500, suffix: "_inaccuracy" };
      Plotly.downloadImage(el, { format: fmt, filename: fileStem(current.name) + size.suffix,
        width: size.width, height: size.height, scale: fmt === "svg" ? 1 : 3 });
    });
  });

  // Start -----------------------------------------------------------------------
  fillSensorSelect();
  fillTypeRadios();
  $("sensor").addEventListener("change", onSensorSelected);
  ["relErr", "acc", "lambda1", "lambda2", "lambda1_size", "lambda2_size"].forEach(function (id) {
    $(id).addEventListener("input", scheduleUpdate);
  });
  // The range plot's layout depends on the screen width
  var lastWidth = window.innerWidth;
  window.addEventListener("resize", function () {
    if (Math.abs(window.innerWidth - lastWidth) > 40) { lastWidth = window.innerWidth; scheduleUpdate(); }
  });
  showTab();
  SENSOR_SELECT_READY = true;
  onSensorSelected();
  showTab();
})();
