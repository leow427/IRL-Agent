#!/usr/bin/env node
// Command-line sketch doctor.
//
// Usage: node check.js some.ino
// Prints one line per problem, like:   12 pwm
// Prints:                              ok
// when there is nothing wrong.
//
// The checking code is NOT duplicated here. It is extracted from the
// <script id="sketch-checker"> block in doctor.html and evaluated, so
// the page and this script always run exactly the same code.

'use strict';

var fs = require('fs');
var path = require('path');

function main() {
  var file = process.argv[2];
  if (!file) {
    console.error('Usage: node check.js some.ino');
    process.exit(1);
  }

  var htmlPath = path.join(__dirname, 'doctor.html');
  var html;
  try {
    html = fs.readFileSync(htmlPath, 'utf8');
  } catch (err) {
    console.error('Could not read ' + htmlPath + ': ' + err.message);
    process.exit(1);
  }

  var match = /<script id="sketch-checker">([\s\S]*?)<\/script>/.exec(html);
  if (!match) {
    console.error('Could not find the sketch-checker block in ' + htmlPath);
    process.exit(1);
  }

  var checkSketch;
  try {
    checkSketch = new Function(match[1] + '\n;return checkSketch;')();
  } catch (err) {
    console.error('Could not load the checker from doctor.html: ' + err.message);
    process.exit(1);
  }
  if (typeof checkSketch !== 'function') {
    console.error('The sketch-checker block did not define checkSketch');
    process.exit(1);
  }

  var source;
  try {
    source = fs.readFileSync(file, 'utf8');
  } catch (err) {
    console.error('Could not read ' + file + ': ' + err.message);
    process.exit(1);
  }

  var diagnostics = checkSketch(source) || [];
  if (!diagnostics.length) {
    console.log('ok');
    return;
  }
  diagnostics.forEach(function (d) {
    console.log(d.line + ' ' + d.code);
  });
}

main();
