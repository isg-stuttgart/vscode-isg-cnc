const fs = require('fs');
// generate a parser from the grammar and write it into a file
var peggy = require('peggy-next');
const tsPegjs = require('ts-pegjs');

try {
    let grammar = fs.readFileSync('./server/src/parserGenerating/ncGrammar.pegjs', 'utf8');
    let parser = peggy.generate(grammar, {
        output: 'source',
        format: 'commonjs',
        plugins: [tsPegjs],
        tspegjs: {
            customHeader: "/* eslint-disable */\n// @ts-nocheck"
        }
    });
    fs.writeFileSync('./server/src/parserGenerating/ncParser.ts', parser);
} catch (error) {
    console.error(error);
    // fail loudly so a broken grammar is caught in the build/CI instead of silently producing nothing
    process.exit(1);
}

