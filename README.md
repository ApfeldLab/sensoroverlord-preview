# SensorOverlord: preview build

Unlisted preview of the rebuilt SensorOverlord web app. It runs entirely in
the browser, with no server. This is not the official site.

There are two versions:

* `index.html`: a JavaScript version of the app. It runs the SensorOverlord
  model in JavaScript, downloads about 2 MB, starts at once and updates results
  as inputs change. Its results agree with the R package for every bundled
  sensor (all ranges are identical; other values agree to the last bit or to
  within ~1e-12, where R's and the browser's maths libraries round
  differently).
* `webr.html`: the Shiny app running R in the browser (Shinylive/webR), as
  before. It downloads about 85 MB and takes about 10 seconds to start.

Files of the JavaScript version: `index.html`, `app.js`, `app.css`,
`sensoroverlord.js` (the model), `data/` (bundled sensors and page text,
generated from the R package), `bootstrap.min.css` and `plotly-basic.min.js`
(plotly.js 2.35.2, MIT). Everything else belongs to the webR version.

SensorOverlord: Stanley, J.A., Johnsen, S.B. & Apfeld, J. The SensorOverlord
predicts the accuracy of measurements with ratiometric biosensors.
Sci Rep 10, 16843 (2020). https://doi.org/10.1038/s41598-020-73987-0
