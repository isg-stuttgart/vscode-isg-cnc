//----------------------------------------------------------
//
//  global initializer
//
//----------------------------------------------------------

{{
	 const types = {
      mainPrg: "mainPrg",
      localSubPrg: "localSubPrg",
      mainPrgName: "mainPrgName",

      // prg calls
      localPrgCall: "localPrgCall",
      localPrgCallName: "localPrgCallName",
      localPrgDefinitionName: "localPrgDefinitionName",
      globalPrgCall: "globalPrgCall",
      globalPrgCallName: "globalPrgCallName",
      localCycleCall: "localCycleCall",
      localCycleCallName: "localCycleCallName",
      globalCycleCall: "globalCycleCall",
      globalCycleCallName: "globalCycleCallName",
      cycleParameter: "cycleParameter",
      cycleParameterAssignment: "cycleParameterAssignment",
      cycleParameterValue: "cycleParameterValue",
      cycleParameterPlaceholder: "cycleParameterPlaceholder",
      cycleCallIncomplete: "cycleCallIncomplete",
      cycleParamList: "cycleParamList",
      
      // other
      toolCall: "toolCall",
      controlBlock: "controlBlock",
      gotoBlocknumber: "gotoBlocknumber",
      gotoLabel: "gotoLabel",
      label: "label",
      multiline: "multiline",
      trash: "trash",
      skipBlock: "skipBlock",
      blockNumber: "blockNumber",
      blockNumberLabel: "blockNumberLabel",
      varDeclaration: "varDeclaration",
      variable:"variable",
      programParameter: "programParameter",
      arithmeticSymbol: "arithmeticSymbol",
      programParameterAssignment: "programParameterAssignment",
      variableAssignment: "variableAssignment",
      variableAssignmentValue: "variableAssignmentValue",
      variableType: "variableType",
      arithmeticExpression: "arithmeticExpression",
      lineComment : "lineComment",
      blockComment: "blockComment",
      
      // matches ending with Doc are interpreted as items within a docComment (see end of file)
  };

  const expressionKinds = {
      literal: "literal",
      constant: "constant",
      reference: "reference",
      unary: "unary",
      binary: "binary",
      function: "function"
  };
  
 class LightMatch {
    location;
    text;
    constructor(location, text) {
        this.location = location;
        this.text = text;
    }
}
  class Match {                                             // holds information about a relevant match
      type;                                                 // the type of the match e.g. prgCall
      name;
      location;                                             // the location of the match
      content;                                              // the syntax tree of this match
      text;
      isMatch = true;
      constructor(type, content, location, text, name) {
        this.type = type;
        this.content = content;
        this.location = location;
        this.text = text;
        this.name = name;
      }
    }
}}

//----------------------------------------------------------
//
//  per-parser initializer
//
//----------------------------------------------------------

{
  const blockedBlockNumbersUnsorted = new Set();                 // these will be removed from numberableLinesUnsorted
  const numberableLinesUnsorted = new Set();
  let mainPrgLoc = null; // range of mainPrg as peggy location

  // Save start time and cancel and throw error when parsing needs more than 10 seconds
  const startTime = Date.now();
  const timeOutMsg = "\n 'Parsing took longer than 5 seconds.' \n";
  function checkTimeout() {
    if(Date.now() - startTime > 5000){
      throw new Error(timeOutMsg);
    }
  }

  function buildBinaryExpression(left, rest) {
    return rest.reduce((expression, item) => ({
      kind: expressionKinds.binary,
      operator: item[1],
      left: expression,
      right: item[3]
    }), left);
  }
}

//----------------------------------------------------------
//
//  parser rules
//
//----------------------------------------------------------

start                                                       // start rule
= fileTree:(file/grayline/anyTrash)*                                        
{
  // remove block numbers from numberableLinesUnsorted
  blockedBlockNumbersUnsorted.forEach(blockNumber => {
    numberableLinesUnsorted.delete(blockNumber);
  });
  return {fileTree:fileTree, numberableLinesUnsorted:numberableLinesUnsorted, mainPrgLoc:mainPrgLoc};
}

anyTrash "anyTrash"                                         // any trash which is not a file, only needed for cancellation after timeout
= char: .
{
  checkTimeout();
  return char
}

file "file"
// each file is a list of programs, also consume lines which cannot be matched otherwise, guarantee that file is parsed succesfully
= file:((grayline? subprogram)* grayline? mainprogram grayline? (grayline? subprogram)*)                

subprogram "subprogram"                                     // a subprogram and/or cycle
= content:("%L" $whitespace+ subprogram_name linebreak? body){ // each subprogram requires a title and a body
 return new Match(types.localSubPrg, content, location(), text(), content[2].name);
}

subprogram_name "subprogram_name"                           // a subprogram name
= name:prgName
{
  return new Match(types.localPrgDefinitionName, text(), location(), text(), name);
}

mainprogram "mainprogram"                                   // the main program
= content:(("%" whitespaces mainPrgName?)? body)            // for a main program, the title is optional
{
  let name = null
  if(content[0] && content[0][2]){
    name = content[0][2].name
  }
  // save range of mainPrg
  mainPrgLoc=location()
  return new Match(types.mainPrg, content, location(), text(), name)
};

mainPrgName "mainPrgName" 
= name:prgName
{
  return new Match(types.mainPrgName, text(), location(), text(), name);
}

prgName "prgName"                                           // a program name
= $(!comment non_linebreak)*{
  blockedBlockNumbersUnsorted.add(location().start.line);
  return text().trim();
}

body "body"                                                 // the body of a (sub-) program
= (!(("%L" whitespace+ name)/("%" whitespaces name?))       // end body when new program part reached
(block/linebreak/.))+                                       // the body is a list of comments and blocks

block "block"                                               // an NC block
= content:(
  grayspace+                                                // comment/whitespace. This is also included in block_body->default_block but needed here to keep only-comment-lines out of numberableLinesUnsorted
/ linebreak
/ skipped_block
/ block_body
){
  checkTimeout();
  return content;
}

skipped_block "skipped_block"                               // a skipped nc block
= content:("/"("10"/digit)?  grayspaces block_body){
    return new Match(types.skipBlock, content, location(), text(), null);
}

block_body "block_body"
= content:(
 n_command?                                                 // each block can be numbered by an n_command
( control_block                                             // a control block, i.e., $IF, $FOR etc.
/ multiline_default_block
/ plaintext_block                                           // some plaintext command, i.e., #MSG SAVE
/ default_block)
linebreak?){                                          // default block, i.e., G01 X12 Y23
// if text is not only whitespace, then add line to numberableLinesUnsorted
  if(text().trim().length>0){
    numberableLinesUnsorted.add(location().start.line);
  }
	return content;
}

control_block "control_block"                               // a control block, i.e., $IF, $ELSE, $SWITCH etc.
= content: (if_block/gotoBlock){
  numberableLinesUnsorted.add(location().start.line);
  numberableLinesUnsorted.add(location().end.line);
  return content;
}

if_block "if_block"                                         // an if block
= if_block_for_indentation                                  // this will be saved in controlBlocks
  elseif_block*                                             // any else-if extensions 
  else_block?                                               // optional else extension
  grayspaces "$ENDIF" grayspaces                            // ends when closed by $ENDIF which does not close inner block                                         
    
if_block_for_indentation
= content:(grayspaces "$IF"                        // begins with $IF line
  if_block_content){
  numberableLinesUnsorted.add(location().start.line);
  return new Match(types.controlBlock, content, location(), text(), null);
}

elseif_block
= content:(grayspaces ("$ELSEIF"                   // begins with $ELSEIF line
   if_block_content)){
  numberableLinesUnsorted.add(location().start.line);
	return new Match(types.controlBlock, content, location(), text(), null);
}

else_block
= grayspaces  content:("$ELSE"                     // begins with $ELSEIF line
   if_block_content){
  numberableLinesUnsorted.add(location().start.line);
	return new Match(types.controlBlock, content, location(), text(), null);
}

if_block_content
= (!("$ELSEIF"/"$ELSE"/"$ENDIF")block)*                     // contains some other blocks while not finished or extended by $ELSE/ELSEIF/ENDIF
  
  
gotoBlock "gotoBlock"
= "$GOTO" gap (gotoNCommand/gotoLabel)

gotoNCommand                                                // goto statement to jump to blocknumber
= "N" id:$non_neg_integer
{
    return new Match(types.gotoBlocknumber, null, location(), text(), id)
}

gotoLabel                                                   // goto statement to jump to label
= "[" name:$([^\]]*) "]"{
  const id = name.toLowerCase()
  return new Match(types.gotoLabel, null, location(), text(), id)
}


plaintext_block "plaintext_block"                           // a block containing #-commands, plaintext command
= grayspaces 
( var_block
/ $("#" trash*))

var_block "var_block"                                       // a block of variable declarations
= content:("#VAR" 
  (n_command/grayline/(!endvar_line (var_dec/parameter_dec/non_linebreak)))*
  grayspaces "#ENDVAR"){
  numberableLinesUnsorted.add(location().start.line);
  numberableLinesUnsorted.add(location().end.line);
  return content;
}

var_dec                                                     // var declaration
= content:(id:var_dec_name $(array_dimensions?) declaredType:(grayspaces ":" grayspaces variable_type grayspaces)? variable_initialization?){
  numberableLinesUnsorted.add(location().start.line);
  const matchLocation = location();
  const matchText = text();
  const trailingWhitespace = matchText.length - matchText.trimEnd().length;
  matchLocation.end.offset -= trailingWhitespace;
  matchLocation.end.column -= trailingWhitespace;
  return new Match(types.varDeclaration, content, matchLocation, matchText.trimEnd(), content[0])
}

// Scalar P-parameters may still be assigned implicitly, but parameter arrays must be declared.
// Reuse varDeclaration so tracking, hover, and declaration lookup can handle both symbol kinds.
parameter_dec
= content:(parameterName:$("P" non_neg_integer) $(array_dimensions?) variable_initialization?) {
  numberableLinesUnsorted.add(location().start.line);
  const matchLocation = location();
  const matchText = text();
  const trailingWhitespace = matchText.length - matchText.trimEnd().length;
  matchLocation.end.offset -= trailingWhitespace;
  matchLocation.end.column -= trailingWhitespace;
  return new Match(
    types.varDeclaration,
    content,
    matchLocation,
    matchText.trimEnd(),
    content[0]
  );
}


array_dimensions
= ("[" integer "]")+

array_index
= "[" grayspaces expression:expression grayspaces "]" {
  return expression;
}

variable_type
= type:data_type {
  return new Match(types.variableType, null, location(), text(), text());
}

variable_initialization
= grayspaces "=" grayspaces variable_assignment_value

endvar_line
= (!"#ENDVAR" non_linebreak)* "#ENDVAR"

multiline_default_block "multiline_default_block"            // a default block over multiple lines, extended by "\" 
= content:(
 multiline_line+
 default_block?                                             
){                                                           // consume the last block, so the first not extended by "\"
	return new Match(types.multiline, content, location(), null, null);
}

multiline_line
= default_block? "\\" grayspaces linebreak                   // at least one line which is extended by \

default_block                                                // line with any whitespaces, paren-comment, program call and commands
= (whitespace+
/ comment                                             
/ prg_call
/ program_parameter_assignment
/ variable_assignment
/ var
/ command
/ parameter
/ label
/ trash)+
linebreak?

variable_assignment
= content:(var grayspaces "=" grayspaces variable_assignment_value) {
  return new Match(types.variableAssignment, content, location(), text(), content[0].name);
}

program_parameter_assignment
= content:(program_parameter grayspaces "=" grayspaces variable_assignment_value) {
  return new Match(types.programParameterAssignment, content, location(), text(), content[0].name);
}

variable_assignment_value
= expression:arithmetic_expression {
  return new Match(types.variableAssignmentValue, expression, location(), text(), expression.text);
}
/ value:$array_initializer {
  return new Match(types.variableAssignmentValue, value, location(), value, value.trim());
}
/ value:string {
  return new Match(types.variableAssignmentValue, value, location(), text(), value);
}
/ value:$("") {
  return new Match(types.variableAssignmentValue, value, location(), value, "");
}

// Array initializers may contain function or grouping brackets, so nested square brackets are
// consumed as part of the same outer initializer.
array_initializer
= "[" (array_initializer / string / [^"\[\]])* "]"


trash                                                       // tokens which cannot be matched by other rules at the moment
= ((!stop_trashing .)+)                         
{return "trash: " + text()}

parameter "parameter"
= "@P" grayspaces "[" (grayspace/var/parameter_trash_token)* "]"

parameter_trash_token "parameter_trash_token"
= $(!(grayspace/var/"]") .)+

var
= id:var_name indexes:array_index* {
  return new Match(
    types.variable,
    { base: id, arrayIndices: indexes },
    location(),
    text(),
    id.name
  );
}

program_parameter
= "P" number:non_neg_integer indexes:array_index* {
  return new Match(
    types.programParameter,
    { baseName: "P" + number, arrayIndices: indexes },
    location(),
    text(),
    "P" + number
  );
}

stop_trashing
= linebreak/"\\"/comment/prg_call/command/control_block_keyword/label/var

control_block_keyword "control_block_keyword"
= "$BREAK"/"$CONTINUE"/"$DO"/"$ENDDO"/"$REPEAT"/"$UNTIL"/"$FOR"/"$ENDFOR"/"$GOTO"/"$IF"/"$ELSEIF"/"$ELSE"/"$ENDIF"/"$SWITCH"/"$CASE"/"$DEFAULT"/"$ENDSWITCH"/"$ENDCASE"/"$WHILE"/"$ENDWHILE"

command "command"                                           // a tool call or other normal command
= (t_command/($([A-Z] number)))                             
 
n_command "n_command"                                       // a command defining the blocknumber, i.e., N010
= "N" id:$non_neg_integer colon:":"?{
  const type = colon?types.blockNumberLabel:types.blockNumber
  return new Match(type, null, location(), text(), id)
}

t_command "t_command"                                       // a command calling a specified tool, i.e., T1
= "T" number {
    return new Match(types.toolCall, null, location(), text(), text());
}

prg_call "prg_call"                                         // a subprogram/cycle call
= cycle_call/local_subprg_call/global_subprg_call

local_subprg_call "local_subprg_call"
= "LL" gap name:prg_name{
	const nameMatch = new Match(types.localPrgCallName, null, name.location, name.text, name.text)
	return new Match(types.localPrgCall, [nameMatch] , location(), text(), name.text);
}

global_subprg_call "global_subprg_call"
= "L" gap name:prg_name{
    const nameMatch = new Match(types.globalPrgCallName, null, name.location, name.text, name.text)
	return new Match(types.globalPrgCall, [nameMatch], location(), text(), name.text);
}

prg_name
= name:(prg_name_string/$(non_delimiter+))
{return new LightMatch(location(), name)}

prg_name_string
= "\"" name:$(non_delimiter+) "\""
 {return name}
  
cycle_call "cycle_call"
= content:(("LL"/"L") gap "CYCLE" grayspaces
  "[" grayspaces ($("NAME" grayspaces "=" grayspaces) prg_name)
  cycle_params cycle_call_closing){                           // brackets can contain a multline or a singleline
  const type = content[0]==="LL"?types.localCycleCall:types.globalCycleCall
  const nameType = content[0]==="LL"?types.localCycleCallName:types.globalCycleCallName
  let nameLM = content[6][1]                                // LightMatch of the cycle name
  const nameMatch = new Match(nameType, null, nameLM.location, nameLM.text, nameLM.text)
  content[6][1] = nameMatch                                 // replace nameLightMatch with nameMatch  
  return new Match(type, content, location(), text(), nameLM.text);
}

cycle_call_closing
= "]"
/ cycle_call_incomplete
/ grayline+ ("]" / cycle_call_incomplete)

cycle_call_incomplete
= &("\r\n" / "\r" / "\n" / !.) {
  return new Match(types.cycleCallIncomplete, null, location(), text(), null);
}

cycle_params = content:(cycle_call_param_multiline/cycle_call_param_line) {
  return new Match(types.cycleParamList, content, location(), text(), null) 
}

cycle_call_param_multiline 
= content:
(cycle_call_param_line "\\" whitespaces linebreak           // at least one line extended by \   
((cycle_call_param_line "\\" whitespaces linebreak)         // any lines extended by \
/ grayline)*                                                // or white/comment lines
cycle_call_param_line linebreak?){
	return new Match(types.multiline, content, location(), text(), null);
}

cycle_call_param_line "cycle_call_param_line"
= ((line_comment/paramAssignement/param/var/cycle_call_param_line_trash_token/$whitespace+))*

param = content:("@" $("P"non_neg_integer)){                // one parameter of a cycle
  return new Match(types.cycleParameter, content, location(), text(), content[1]);
}

paramAssignement =                                          // one param assignement, meaning a param name followed by a var/string/value
content:(param grayspaces "=" grayspaces cycle_param_value){
  return new Match(types.cycleParameterAssignment, content, location(), text(), content[0].name);
}

cycle_param_value = content:(string/arithmetic_expression/cycle_parameter_placeholder/cycle_call_param_line_trash_token?) {
  return new Match(types.cycleParameterValue, content, location(), text(), null);
}

cycle_parameter_placeholder
= value:$("[" [^\]\r\n]* "]") {
  return new Match(types.cycleParameterPlaceholder, null, location(), value, null);
}

cycle_call_param_line_trash_token                           // trashes non-relevant tokens in cycle call parameters
= $(!("]"/"\r"/"\n"/"\\"/param/paramAssignement/line_comment/var/whitespace) .)+

// Expressions enter at the lowest-precedence rule. Each following rule delegates to the next
// higher-precedence rule, so 1 + 2 * 3 becomes 1 + (2 * 3) while preserving CNC operator priority.
arithmetic_expression
= expression:expression {
  return new Match(types.arithmeticExpression, expression, location(), text(), null);
}

// Public entry point for expression syntax; logical_or is only the lowest-precedence operator level.
expression
= logical_or

// Binary rules collect one "left" operand and zero or more "operator + right operand" items in
// "rest". buildBinaryExpression folds them left-to-right into a nested binary-expression AST.
logical_or
= left:logical_xor rest:(grayspaces ("||" / keyword_or) grayspaces logical_xor)* {
  return buildBinaryExpression(left, rest);
}

logical_xor
= left:logical_and rest:(grayspaces keyword_xor grayspaces logical_and)* {
  return buildBinaryExpression(left, rest);
}

logical_and
= left:comparison rest:(grayspaces ("&&" / keyword_and) grayspaces comparison)* {
  return buildBinaryExpression(left, rest);
}

comparison
= left:bitwise_or rest:(grayspaces ("<=" / ">=" / "==" / "!=" / "<" / ">") grayspaces bitwise_or)* {
  return buildBinaryExpression(left, rest);
}

bitwise_or
= left:bitwise_xor rest:(grayspaces bitwise_or_operator grayspaces bitwise_xor)* {
  return buildBinaryExpression(left, rest);
}

bitwise_xor
= left:bitwise_and rest:(grayspaces "^" grayspaces bitwise_and)* {
  return buildBinaryExpression(left, rest);
}

bitwise_and
= left:additive rest:(grayspaces bitwise_and_operator grayspaces additive)* {
  return buildBinaryExpression(left, rest);
}

additive
= left:multiplicative rest:(grayspaces ("+" / "-") grayspaces multiplicative)* {
  return buildBinaryExpression(left, rest);
}

multiplicative
= left:power rest:(grayspaces multiplicative_operator grayspaces power)* {
  return buildBinaryExpression(left, rest);
}

// Exponentiation differs from the left-associative rules above: the right operand is another
// power expression, so 2 ** 3 ** 2 is represented as 2 ** (3 ** 2).
power
= left:unary grayspaces "**" grayspaces right:power {
  return { kind: expressionKinds.binary, operator: "**", left: left, right: right };
}
/ unary

// Unary operators are recursive on their argument, allowing chains such as --P1.
unary
= operator:("+" / "-") grayspaces argument:unary {
  return { kind: expressionKinds.unary, operator: operator, argument: argument };
}
/ primary

// Primary expressions are indivisible operands. Square brackets group an expression.
primary
= arithmetic_function
/ grayspaces "[" grayspaces expression:expression grayspaces "]" {
  return expression;
}
/ value:number {
  return { kind: expressionKinds.literal, value: value, sourceValue: value };
}
/ value:("TRUE" / "FALSE") {
  return {
    kind: expressionKinds.literal,
    value: value === "TRUE" ? 1 : 0,
    sourceValue: value
  };
}
/ constant:"PI" {
  return { kind: expressionKinds.constant, name: constant };
}
/ reference:var {
  return { kind: expressionKinds.reference, reference: reference };
}
/ reference:program_parameter {
  return { kind: expressionKinds.reference, reference: reference };
}
/ reference:indexed_unknown_reference {
  return { kind: expressionKinds.reference, reference: reference };
}
/ reference:arithmetic_symbol {
  return { kind: expressionKinds.reference, reference: reference };
}

indexed_unknown_reference
= name:$([A-Za-z_][A-Za-z_0-9.]*) indices:$("[" [^\]\r\n]* "]")+ {
  return new Match(types.arithmeticSymbol, null, location(), text(), name + indices);
}

// Function arguments reuse expression, which means every argument accepts the complete expression
// grammar. Commas separate arguments; the parser does not constrain function-specific arity.
arithmetic_function
= name:$(
  "ABS" / "SQRT" / "SQR" / "EXP" / "LN" / "DEXP" / "LOG" /
  "INV" / "NOT" /
  "SIN" / "COS" / "TAN" / "COT" / "ASIN" / "ACOS" / "ATAN2" / "ATAN" / "ACOT" /
  "INT" / "FRACT" / "ROUND" / "CEIL" / "FLOOR" /
  "MIN" / "MAX" / "SIGN" / "EXIST" / "SIZEOF")
  grayspaces "[" grayspaces
  args:(first:expression rest:(grayspaces "," grayspaces value:expression { return value; })* {
    return [first, ...rest];
  })?
  grayspaces "]" {
  return { kind: expressionKinds.function, name: name, arguments: args ?? [] };
}

// M/H symbols are represented as references so the evaluator can resolve them or mark them unknown.
arithmetic_symbol
= prefix:("M" / "H") number:non_neg_integer {
  return new Match(types.arithmeticSymbol, null, location(), text(), prefix + number);
}

// Keyword operators require a non-identifier boundary to avoid splitting names with OR/AND/MOD
// suffixes. Symbolic operators exclude their doubled logical variants.
keyword_or = "OR" ![_a-zA-Z0-9] { return "OR"; }
keyword_xor = "XOR" ![_a-zA-Z0-9] { return "XOR"; }
keyword_and = "AND" ![_a-zA-Z0-9] { return "AND"; }
keyword_mod = "MOD" ![_a-zA-Z0-9] { return "MOD"; }
bitwise_or_operator = "|" !"|" { return "|"; }
bitwise_and_operator = "&" !"&" { return "&"; }
multiplicative_operator
= "*" !"*" { return "*"; }
/ "/" { return "/"; }
/ keyword_mod

label                                                       // a label to which you can jump by goto statement
= "[" name:$([^\]]*) "]"{
  const id = name.toLowerCase()                             // labels are not case sensitive
  return new Match(types.label, null, location(), text(), id) 
}

data_type = 
  $("BOOLEAN"/"SGN08"/"UNS08"/"SGN16"/"UNS16"/"SGN32"/"UNS32"/"REAL64"/"REAL"/
  ("STRING[" (("12"[0-6]) / ("1"[01][0-9]) / ([1-9][0-9]) / ([0-9]))  "]")) // STRING[i] with i = 1...126 (longer alternatives first so ordered choice reaches 100/110/120-126)


var_dec_name
= $(("V." ("P"/"S"/"L"/"CYC") ".") name) 

var_name
=  var_dec_name                                             // copy of var_dec_name because we don't want var_dec_name to include the same type for definition searching
{
  return new Match(types.variable, text(), location(), text(), text()) 
}
gap                                                         // a gap
= paren_comment* whitespace grayspaces                      // at least one whitespace surrounded by grayspace

grayspace "grayspace"                                       // grayspace, a generalization whitespace, contains whitespace/comments
= whitespace                                               
/ comment

grayspaces "grayspaces"
= ($whitespace+/comment)*

grayline "grayline"
= grayspaces linebreak
/ (whitespace/comment)+

comment "comment"                                           // comments are either:
= line_comment                                              // line comments, i.e.,  ";" or "()" or
/ block_comment                                             // block comments, i.e., #COMMENT BEGIN/END

line_comment "line_comment"                                 // a line comment is either:
= paren_comment                                             // with parenthesis or
/ semicolon_comment                                         // after semicolon

paren_comment "paren_comment"                               // a line comment with parenthesis
= "(" content:$([^)\r\n]*) ")"? 
{ return new Match(types.lineComment, content.trim(), location(), text(), null)}

semicolon_comment "semicolon_comment"                       // a line comment after a semicolon
= ";" content:$([^\r\n]*)
{ return new Match(types.lineComment, content.trim(), location(), text(), null)}

block_comment "block_comment"                               // a block comment
= program_doc_block_comment

whitespace "whitespace"                                     // a whitespace, without linebreak
= [\t ]

whitespaces "whitespaces"
= whitespace*
{return text()}

linebreak "linebreak"                                       // a linebreak
= "\r\n"                                                    // Windows
/ "\r"                                                      // old Macintosh
/ "\n"                                                      // Unix, Linux, *nix

non_linebreak "non_linebreak"                               // a non-linebreak
= [^\n\r]

integer "integer"                                           // an integer
= "-"? non_neg_integer

non_neg_integer "non_neg_integer"                           // a non-negative integer
= $digit+

number "number"                                             // a number
= integer ("." non_neg_integer)?
{return text()}

name "name"                                                 // a name/identifier consisting of alphabetical Characters, "_" and "."
= $[_a-zA-Z0-9.]+

digit "digit" = $[0-9]                                      // a digit

non_delimiter "non_delimiter"                               // a non-delimiter
= [^\t ();"\[\],#$\n\r]

string "string"                                             // a string
= "\"" [^\"]* "\""
{return text()}

//----------------------------------------------------------
//
//  Rules for Program Docs
//
//----------------------------------------------------------
program_doc_block_comment "program_doc_block_comment"
= "#COMMENT" whitespace+ "BEGIN" whitespace*                // consume #COMMENT BEGIN PROGRAM
  content: program_doc_block_comment_body
  comment_end                                               // consume #COMMENT END
{ return new Match(types.blockComment, content, location(), text(), null)}

program_doc_block_comment_body "program_doc_block_comment_body"
= (
program_doc_block_comment_body_keyword_line
/ $((!program_doc_block_comment_body_special_case .)+)
)*
  
program_doc_block_comment_body_special_case "program_doc_block_comment_body_special_case"
= program_doc_block_comment_body_keyword_line
/ $comment_end

program_doc_block_comment_body_keyword_line "program_doc_block_comment_body_keyword_line"
= "@" keyword:$(!(whitespace/comment_end) .)* whitespace* 
name:name? whitespace* ("-" whitespace*)? 
rest:$((!(program_doc_block_comment_body_special_case/markdownLinebreak) .)*)
markdownLinebreak?
{
  const type = keyword += "Doc";
  return new Match(type, rest.trim(), location(), text(), name)
}

comment_end "comment_end"
= "#COMMENT" whitespace+ "END"

markdownLinebreak "markdownLinebreak" 
= $(linebreak whitespaces linebreak (linebreak/whitespace)*)  // consume markdown linebreak plus trailing whitespaces/linebreaks