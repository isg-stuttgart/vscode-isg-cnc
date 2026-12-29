import { Match } from "./parserClasses";
import {
    ArithmeticExpressionErrorCode
} from "./arithmeticExpressionErrors";

type ArithmeticPrimitive = number | string;

/** Certainty of a statically evaluated expression result. */
export enum ArithmeticCertainty {
    certain = "certain",
    possible = "possible",
    unknown = "unknown"
}

/** AST node containing a numeric literal and its original source spelling. */
interface LiteralNode {
    /** Discriminator for literal expression nodes. */
    kind: "literal";
    /** Numeric source representation accepted by the evaluator. */
    value: string;
    /** Exact literal spelling retained by the parser. */
    sourceValue: string;
}

/** AST node referencing a documented CNC constant. */
interface ConstantNode {
    /** Discriminator for constant expression nodes. */
    kind: "constant";
    /** Constant identifier; currently only PI is supported. */
    name: "PI";
}

/** AST node referencing a tracked variable, P-parameter, or arithmetic symbol. */
interface ReferenceNode {
    /** Discriminator for reference expression nodes. */
    kind: "reference";
    /** Parser match describing the referenced symbol. */
    reference: Match;
}

/** AST node applying a unary plus or minus operator. */
interface UnaryNode {
    /** Discriminator for unary expression nodes. */
    kind: "unary";
    /** Unary operator. */
    operator: "+" | "-";
    /** Operand affected by the unary operator. */
    argument: ArithmeticNode;
}

/** AST node representing an infix binary operation. */
interface BinaryNode {
    /** Discriminator for binary expression nodes. */
    kind: "binary";
    /** CNC arithmetic, bitwise, comparison, or logical operator. */
    operator: string;
    /** Left operand. */
    left: ArithmeticNode;
    /** Right operand. */
    right: ArithmeticNode;
}

/** AST node representing a call to a documented CNC function. */
interface FunctionNode {
    /** Discriminator for function expression nodes. */
    kind: "function";
    /** Function name as written in the source expression. */
    name: string;
    /** Parsed argument expressions. */
    arguments: ArithmeticNode[];
}

/** Union of all expression AST node variants produced by the grammar. */
export type ArithmeticNode = LiteralNode | ConstantNode | ReferenceNode | UnaryNode | BinaryNode | FunctionNode;

/** One resolved value supplied for a variable or P-parameter reference. */
export interface ArithmeticReferenceState {
    values: ArithmeticPrimitive[];
    /** Whether the resolved reference is certain, control-flow dependent, or unknown. */
    certainty: ArithmeticCertainty;
    /** Structural issues such as invalid array dimensions or bounds. */
    issues?: ArithmeticIssue[];
    /** Declared array dimensions, available when the reference names an array base. */
    arrayDimensions?: number[];
    /** Whether the referenced symbol or concrete array element is known to exist. */
    exists?: boolean;
}

/** A proven problem while evaluating an arithmetic expression. */
export interface ArithmeticIssue {
    code: ArithmeticExpressionErrorCode;
    functionName?: string;
    operator?: string;
    expectedArguments?: number;
    symbolName?: string;
    index?: number;
    expectedDimensions?: number;
    actualDimensions?: number;
    dimension?: number;
    upperBound?: number;
    expectedElements?: number;
    actualElements?: number;
}

/** The conservative result of evaluating one arithmetic expression AST. */
export interface ArithmeticEvaluation {
    values: ArithmeticPrimitive[];
    /** Whether the result is certain, control-flow dependent, or unknown. */
    certainty: ArithmeticCertainty;
    issues: ArithmeticIssue[];
}

/**
 * Resolves one V-variable or P-parameter reference.
 *
 * Array indices are evaluated before this callback so the tracking layer receives concrete
 * numeric coordinates. Keeping this boundary explicit avoids parsing formatted symbol strings
 * inside the arithmetic evaluator.
 */
type ResolveReference = (name: string, indices?: number[]) => ArithmeticReferenceState | null;

const UINT32_MAX = 0xFFFFFFFF;

/**
 * Evaluates an arithmetic expression AST without dynamic JavaScript code execution.
 *
 * Unknown or dynamic references preserve an unknown result. Known possible values are evaluated
 * combinatorially and returned as a deduplicated set, with domain issues collected alongside them.
 *
 * @param expression The expression AST from an arithmeticExpression parser match.
 * @param resolveReference Resolves a V-variable or P-parameter to its known values.
 * @returns Known values, uncertainty, and arithmetic/domain problems.
 */
export function evaluateArithmeticExpression(
    expression: unknown,
    resolveReference: ResolveReference
): ArithmeticEvaluation {
    const result = evaluateNode(expression as ArithmeticNode, resolveReference);
    return {
        values: uniquePrimitives(result.values),
        certainty: result.certainty,
        issues: uniqueIssues(result.issues)
    };
}

/**
 * Evaluates one AST node and recursively combines child results.
 *
 * @param node The expression node to evaluate.
 * @param resolveReference Resolves references against tracked document state.
 * @returns The node's possible values and any domain issues.
 */
function evaluateNode(node: ArithmeticNode, resolveReference: ResolveReference): ArithmeticEvaluation {
    switch (node.kind) {
        case "literal":
            return valueEvaluation([Number(node.value)]);
        case "constant":
            return valueEvaluation([Math.PI]);
        case "reference":
            return evaluateReference(node, resolveReference);
        case "unary": {
            const argument = evaluateNode(node.argument, resolveReference);
            return combine(argument, values => values.flatMap(value => applyUnary(node.operator, value)));
        }
        case "binary":
            return evaluateBinary(node, resolveReference);
        case "function":
            return evaluateFunction(node, resolveReference);
        default:
            return unknownEvaluation();
    }
}

/**
 * Resolves a scalar or indexed symbol reference.
 *
 * Every index can itself be a complete arithmetic expression. Multiple possible index values are
 * combined conservatively, while runtime-dependent or non-integer indices remain unknown.
 */
function evaluateReference(
    node: ReferenceNode,
    resolveReference: ResolveReference
): ArithmeticEvaluation {
    const reference = node.reference.name;
    if (!reference) {
        return unknownEvaluation();
    }
    const content = node.reference.content as {
        baseName?: string;
        arrayIndices?: ArithmeticNode[];
    } | null;
    const arrayIndices = content?.arrayIndices ?? [];

    // Scalar references use the normal symbol state; array logic is only needed when index ASTs exist.
    if (arrayIndices.length === 0) {
        const state = resolveReference(reference);
        return state
            ? {
                values: state.values,
                certainty: state.values.length === 0 && !state.issues?.length
                    ? ArithmeticCertainty.unknown
                    : state.certainty,
                issues: state.issues ?? []
            }
            : unknownEvaluation();
    }

    // Evaluate each index as a regular CNC expression, including references and nested arithmetic.
    const evaluatedIndices = arrayIndices.map(index => evaluateNode(index, resolveReference));
    const issues = evaluatedIndices.flatMap(index => index.issues);

    // A runtime-unknown index can target any element, so the reference cannot be resolved safely.
    if (evaluatedIndices.some(index =>
        index.certainty === ArithmeticCertainty.unknown || index.values.length === 0
    )) {
        return {
            values: [],
            certainty: ArithmeticCertainty.unknown,
            issues: uniqueIssues(issues)
        };
    }

    // Combine all possible index values because a branch-dependent index can address several elements.
    const indexGroups = cartesianProduct(evaluatedIndices.map(index => index.values));
    const values: ArithmeticPrimitive[] = [];
    const referenceIssues = [...issues];
    for (const group of indexGroups) {
        const numericIndices = group.map(requireNumber);

        // CNC array indices must be non-negative integers; report the precise failing dimension.
        const invalidIndex = numericIndices.findIndex(index =>
            index === null || !Number.isInteger(index) || index < 0
        );
        if (invalidIndex >= 0) {
            referenceIssues.push({
                code: ArithmeticExpressionErrorCode.arrayIndexInteger,
                symbolName: reference,
                index: Number(numericIndices[invalidIndex]),
                dimension: invalidIndex + 1
            });
            continue;
        }

        // Resolve each concrete coordinate through the tracking layer, which also checks declaration bounds.
        const state = resolveReference(reference, numericIndices as number[]);
        if (!state) {
            continue;
        }
        values.push(...state.values);
        referenceIssues.push(...state.issues ?? []);
    }

    // Multiple resolved elements, or possible index branches, make the final value equally possible.
    return {
        values: uniquePrimitives(values),
        // No value and no issue: the referenced element is runtime-dependent.
        certainty: values.length === 0 && referenceIssues.length === 0
            ? ArithmeticCertainty.unknown
            // No value but a structural issue: the invalid access is definite.
            : values.length === 0
                ? ArithmeticCertainty.certain
                // Branch-dependent indices or multiple coordinates can select different elements.
                : evaluatedIndices.some(index => index.certainty === ArithmeticCertainty.possible)
                || indexGroups.length > 1
                ? ArithmeticCertainty.possible
                // One concrete, valid element produces a certain value.
                : ArithmeticCertainty.certain,
        issues: uniqueIssues(referenceIssues)
    };
}

/**
 * Evaluates both sides of a binary operation and combines every known value pair.
 *
 * @param node The binary AST node.
 * @param resolveReference Resolves referenced symbols.
 * @returns All possible operation results and collected issues.
 */
function evaluateBinary(node: BinaryNode, resolveReference: ResolveReference): ArithmeticEvaluation {
    const left = evaluateNode(node.left, resolveReference);
    const right = evaluateNode(node.right, resolveReference);
    const mergedIssues = [...left.issues, ...right.issues];
    if (left.certainty === ArithmeticCertainty.unknown || right.certainty === ArithmeticCertainty.unknown
        || !left.values.length || !right.values.length) {
        return {
            values: [],
            certainty: ArithmeticCertainty.unknown,
            issues: mergedIssues
        };
    }
    // Build the conservative Cartesian product for possible values from branches.
    const values: ArithmeticPrimitive[] = [];
    const issues = [...mergedIssues];
    for (const leftValue of left.values) {
        for (const rightValue of right.values) {
            const evaluated = applyBinary(node.operator, leftValue, rightValue);
            values.push(...evaluated.values);
            issues.push(...evaluated.issues);
        }
    }
    return {
        values: uniquePrimitives(values),
        certainty: mergeCertainty(left.certainty, right.certainty, values.length),
        issues: uniqueIssues(issues)
    };
}

/**
 * Evaluates every function argument and dispatches valid argument combinations by function name.
 *
 * @param node The function AST node.
 * @param resolveReference Resolves referenced symbols.
 * @returns All possible function results and domain or arity issues.
 */
function evaluateFunction(node: FunctionNode, resolveReference: ResolveReference): ArithmeticEvaluation {
    // SIZEOF reads declaration metadata and therefore cannot use the normal numeric argument path.
    if (node.name.toUpperCase() === "SIZEOF") {
        return evaluateSizeOf(node.arguments, resolveReference);
    }
    if (node.name.toUpperCase() === "EXIST") {
        return evaluateExist(node.arguments, resolveReference);
    }
    const evaluatedArguments = node.arguments.map(argument => evaluateNode(argument, resolveReference));
    const issues = evaluatedArguments.flatMap(argument => argument.issues);
    if (evaluatedArguments.some(argument =>
        argument.certainty === ArithmeticCertainty.unknown || argument.values.length === 0
    )) {
        return {
            values: [],
            certainty: ArithmeticCertainty.unknown,
            issues: uniqueIssues(issues)
        };
    }
    const argumentGroups = cartesianProduct(evaluatedArguments.map(argument => argument.values));
    const values: ArithmeticPrimitive[] = [];
    for (const group of argumentGroups) {
        const evaluated = applyFunction(node.name.toUpperCase(), group);
        values.push(...evaluated.values);
        issues.push(...evaluated.issues);
    }
    return {
        values: uniquePrimitives(values),
        certainty: mergeCertainties(evaluatedArguments.map(argument => argument.certainty), values.length),
        issues: uniqueIssues(issues)
    };
}

/**
 * Evaluates SIZEOF from a local symbol's declared dimensions.
 *
 * The dimension argument is one-based. Omitting it selects the first dimension; asking for a
 * missing dimension or a non-array symbol returns -1, as documented by the CNC.
 */
function evaluateSizeOf(
    arguments_: ArithmeticNode[],
    resolveReference: ResolveReference
): ArithmeticEvaluation {
    // SIZEOF accepts an array name and optionally a one-based dimension number.
    if (arguments_.length < 1 || arguments_.length > 2) {
        return issueEvaluation(ArithmeticExpressionErrorCode.functionArguments, {
            functionName: "SIZEOF",
            expectedArguments: arguments_.length < 1 ? 1 : 2
        });
    }

    // The first argument must be a symbol, not an already evaluated numeric expression.
    const arrayNode = arguments_[0];
    if (arrayNode.kind !== "reference" || !arrayNode.reference.name) {
        return valueEvaluation([-1]);
    }

    // Omitting the second argument means dimension 1; otherwise evaluate it normally.
    const dimensionResult = arguments_.length === 1
        ? valueEvaluation([1])
        : evaluateNode(arguments_[1], resolveReference);

    // A runtime-dependent dimension cannot be answered statically.
    if (dimensionResult.certainty === ArithmeticCertainty.unknown
        || dimensionResult.values.length === 0) {
        return {
            values: [],
            certainty: ArithmeticCertainty.unknown,
            issues: dimensionResult.issues
        };
    }

    // CNC returns -1 for invalid dimension values rather than reporting an arithmetic-domain error.
    if (dimensionResult.values.some(value =>
        typeof value !== "number" || !Number.isInteger(value)
    )) {
        return valueEvaluation([-1]);
    }

    // Ask the tracking layer for declaration metadata instead of reading array element values.
    const referenceState = resolveReference(arrayNode.reference.name);
    if (!referenceState) {
        return unknownEvaluation();
    }

    // Known scalars and symbols without array dimensions also return -1.
    const dimensions = referenceState.arrayDimensions;
    if (!dimensions) {
        return valueEvaluation([-1]);
    }

    // Convert each possible one-based dimension number to its declared size.
    const sizes = dimensionResult.values.map(value => {
        const dimension = Number(value);
        return dimension >= 1 && dimension <= dimensions.length
            ? dimensions[dimension - 1]
            : -1;
    });
    return {
        values: uniquePrimitives(sizes),
        certainty: dimensionResult.certainty === ArithmeticCertainty.possible || sizes.length > 1
            ? ArithmeticCertainty.possible
            : ArithmeticCertainty.certain,
        issues: dimensionResult.issues
    };
}

/**
 * Evaluates EXIST for locally provable V-variables and P-parameters.
 *
 * `EXIST` tests a symbol name; it does not read the symbol's value. This is important for arrays:
 * the array element must be selected with valid indices before its existence can be checked.
 *
 * Locally declared V-variables and P-parameters return TRUE (1) or FALSE (0). External symbols and
 * symbols controlled at runtime remain unknown because the editor cannot prove their current state.
 */
function evaluateExist(
    arguments_: ArithmeticNode[],
    resolveReference: ResolveReference
): ArithmeticEvaluation {
    // EXIST supports exactly one argument, for example EXIST[V.L.Value] or EXIST[P10[0]].
    if (arguments_.length !== 1) {
        return issueEvaluation(ArithmeticExpressionErrorCode.functionArguments, {
            functionName: "EXIST",
            expectedArguments: 1
        });
    }

    // A numeric or non-symbol expression cannot be used as an existence target.
    const target = arguments_[0];
    if (target.kind !== "reference" || !target.reference.name) {
        return unknownEvaluation();
    }

    const content = target.reference.content as {
        arrayIndices?: ArithmeticNode[];
    } | null;
    const arrayIndices = content?.arrayIndices ?? [];

    // Scalar symbols can be answered directly from tracking metadata.
    if (arrayIndices.length === 0) {
        const state = resolveReference(target.reference.name);
        return state?.exists === undefined
            ? unknownEvaluation()
            : valueEvaluation([state.exists ? 1 : 0]);
    }

    // Array indices are normal arithmetic expressions, for example A[P1 + 1].
    const evaluatedIndices = arrayIndices.map(index => evaluateNode(index, resolveReference));
    const issues = evaluatedIndices.flatMap(index => index.issues);

    // If one index is runtime-dependent, no single element can be selected safely.
    if (evaluatedIndices.some(index =>
        index.certainty === ArithmeticCertainty.unknown || index.values.length === 0
    )) {
        return {
            values: [],
            certainty: ArithmeticCertainty.unknown,
            issues: uniqueIssues(issues)
        };
    }

    // Build every possible coordinate combination for control-flow-dependent index values.
    const indexGroups = cartesianProduct(evaluatedIndices.map(index => index.values));
    const results: ArithmeticPrimitive[] = [];
    for (const group of indexGroups) {
        const numericIndices = group.map(requireNumber);

        // Non-integer coordinates cannot identify a valid array element.
        if (numericIndices.some(index => index === null || !Number.isInteger(index))) {
            results.push(0);
            continue;
        }

        // The tracking layer validates dimensions and bounds and reports whether the element exists.
        const state = resolveReference(target.reference.name, numericIndices as number[]);
        if (!state || state.exists === undefined) {
            return unknownEvaluation();
        }
        results.push(state.exists ? 1 : 0);
    }

    // Multiple coordinates can produce both TRUE and FALSE, so the result is then "possible".
    return {
        values: uniquePrimitives(results),
        certainty: evaluatedIndices.some(index =>
            index.certainty === ArithmeticCertainty.possible
        ) || results.length > 1
            ? ArithmeticCertainty.possible
            : ArithmeticCertainty.certain,
        issues: uniqueIssues(issues)
    };
}

/**
 * Applies a unary arithmetic operator to one primitive.
 *
 * @param operator The unary operator.
 * @param value The operand.
 * @returns The resulting values, or an empty list for a non-numeric operand.
 */
function applyUnary(operator: string, value: ArithmeticPrimitive): ArithmeticPrimitive[] {
    const numeric = requireNumber(value);
    return numeric === null ? [] : [operator === "-" ? -numeric : numeric];
}

/**
 * Applies one infix CNC operator to a pair of primitive values.
 *
 * @param operator The parsed binary operator.
 * @param leftValue The evaluated left operand.
 * @param rightValue The evaluated right operand.
 * @returns The operation result or a semantic issue.
 */
function applyBinary(
    operator: string,
    leftValue: ArithmeticPrimitive,
    rightValue: ArithmeticPrimitive
): ArithmeticEvaluation {
    const left = requireNumber(leftValue);
    const right = requireNumber(rightValue);
    if (left === null || right === null) {
        return unknownEvaluation();
    }
    // Arithmetic, bitwise, comparison, and logical operators follow CNC semantics rather than
    // JavaScript coercion rules.
    switch (operator.toUpperCase()) {
        case "+":
            return valueEvaluation([left + right]);
        case "-":
            return valueEvaluation([left - right]);
        case "*":
            return valueEvaluation([left * right]);
        case "/":
            return right === 0
                ? issueEvaluation(ArithmeticExpressionErrorCode.divisionByZero)
                : valueEvaluation([left / right]);
        case "**":
            return valueEvaluation([left ** right]);
        case "MOD":
            return right === 0
                ? issueEvaluation(ArithmeticExpressionErrorCode.moduloByZero)
                : valueEvaluation([left % right]);
        case "&":
            return applyUnsignedBitwise(left, right, (a, b) => a & b, operator);
        case "|":
            return applyUnsignedBitwise(left, right, (a, b) => a | b, operator);
        case "^":
            return applyUnsignedBitwise(left, right, (a, b) => a ^ b, operator);
        case "==":
            return valueEvaluation([left === right ? 1 : 0]);
        case "!=":
            return valueEvaluation([left !== right ? 1 : 0]);
        case ">=":
            return valueEvaluation([left >= right ? 1 : 0]);
        case "<=":
            return valueEvaluation([left <= right ? 1 : 0]);
        case ">":
            return valueEvaluation([left > right ? 1 : 0]);
        case "<":
            return valueEvaluation([left < right ? 1 : 0]);
        case "&&":
        case "AND":
            return applyLogical(left, right, (a, b) => a && b, operator);
        case "||":
        case "OR":
            return applyLogical(left, right, (a, b) => a || b, operator);
        case "XOR":
            return applyLogical(left, right, (a, b) => a !== b, operator);
        default:
            return unknownEvaluation();
    }
}

/**
 * Dispatches a documented CNC function to its explicit implementation.
 *
 * @param name The normalized function name.
 * @param values One evaluated argument combination.
 * @returns The function result or a domain/arity issue.
 */
function applyFunction(name: string, values: ArithmeticPrimitive[]): ArithmeticEvaluation {
    const numeric = values.map(requireNumber);
    if (numeric.some(value => value === null)) {
        return unknownEvaluation();
    }
    const args = numeric as number[];
    const singleArgument = (operation: (value: number) => number) =>
        requireArgumentCount(name, args, 1, () => valueEvaluation([operation(args[0])]));

    switch (name) {
        case "ABS":
            return singleArgument(Math.abs);
        case "SQR":
            return singleArgument(value => value * value);
        case "SQRT":
            return positiveFunction(name, args, Math.sqrt);
        case "EXP":
            return singleArgument(Math.exp);
        case "DEXP":
            return singleArgument(value => 10 ** value);
        case "LN":
            return positiveFunction(name, args, Math.log);
        case "LOG":
            return positiveFunction(name, args, Math.log10);
        case "SIN":
            return singleArgument(value => Math.sin(toRadians(value)));
        case "COS":
            return singleArgument(value => Math.cos(toRadians(value)));
        case "TAN":
            return angleFunction(name, args, 90, value => Math.tan(toRadians(value)));
        case "COT":
            return angleFunction(name, args, 0, value => 1 / Math.tan(toRadians(value)));
        case "ASIN":
            return boundedArcFunction(name, args, Math.asin);
        case "ACOS":
            return boundedArcFunction(name, args, Math.acos);
        case "ATAN":
            return singleArgument(value => toDegrees(Math.atan(value)));
        case "ACOT":
            return singleArgument(value => toDegrees(Math.atan2(1, value)));
        case "ATAN2":
            return requireArgumentCount(name, args, 2, () =>
                valueEvaluation([args[0] === 0 && args[1] === 0 ? 0 : toDegrees(Math.atan2(args[0], args[1]))])
            );
        case "INT":
            return singleArgument(Math.trunc);
        case "FRACT":
            return singleArgument(value => value - Math.trunc(value));
        case "ROUND":
            return singleArgument(Math.round);
        case "CEIL":
            return singleArgument(Math.ceil);
        case "FLOOR":
            return singleArgument(Math.floor);
        case "MIN":
            return requireArgumentCount(name, args, 2, () => valueEvaluation([Math.min(args[0], args[1])]));
        case "MAX":
            return requireArgumentCount(name, args, 2, () => valueEvaluation([Math.max(args[0], args[1])]));
        case "SIGN":
            return singleArgument(Math.sign);
        case "NOT":
            return singleArgument(value => cncBoolean(!isCncTrue(value)));
        case "INV":
            return unsignedFunction(name, args, value => ~value >>> 0);
        default:
            return unknownEvaluation();
    }
}

/**
 * Evaluates a single-argument function whose input must be greater than zero.
 *
 * @param name The function name used in diagnostics.
 * @param args Evaluated numeric arguments.
 * @param operation The implementation called after domain validation.
 * @returns A value, arity issue, or positive-domain issue.
 */
function positiveFunction(
    name: string,
    args: number[],
    operation: (value: number) => number
): ArithmeticEvaluation {
    return requireArgumentCount(name, args, 1, () => args[0] <= 0
        ? issueEvaluation(functionDomainCode(name))
        : valueEvaluation([operation(args[0])])
    );
}

/**
 * Evaluates a trigonometric function with a periodic forbidden input angle.
 *
 * @param name The function name used in diagnostics.
 * @param args Evaluated numeric arguments.
 * @param forbiddenAngle The disallowed angle modulo 180 degrees.
 * @param operation The trigonometric implementation.
 * @returns A value or an angle-domain issue.
 */
function angleFunction(
    name: string,
    args: number[],
    forbiddenAngle: number,
    operation: (value: number) => number
): ArithmeticEvaluation {
    return requireArgumentCount(name, args, 1, () => normalizeDegrees(args[0]) === forbiddenAngle
        ? issueEvaluation(name === "TAN"
            ? ArithmeticExpressionErrorCode.tanDomain
            : ArithmeticExpressionErrorCode.cotDomain)
        : valueEvaluation([operation(args[0])])
    );
}

/**
 * Evaluates ASIN or ACOS after checking the documented `[-1, 1]` domain.
 *
 * @param name The inverse trigonometric function name.
 * @param args Evaluated numeric arguments.
 * @param operation The inverse trigonometric implementation.
 * @returns A degree value or a range issue.
 */
function boundedArcFunction(
    name: string,
    args: number[],
    operation: (value: number) => number
): ArithmeticEvaluation {
    return requireArgumentCount(name, args, 1, () => args[0] < -1 || args[0] > 1
        ? issueEvaluation(name === "ASIN"
            ? ArithmeticExpressionErrorCode.asinDomain
            : ArithmeticExpressionErrorCode.acosDomain)
        : valueEvaluation([toDegrees(operation(args[0]))])
    );
}

/**
 * Evaluates a single-argument function requiring an UNS32-compatible operand.
 *
 * @param name The function name used in diagnostics.
 * @param args Evaluated numeric arguments.
 * @param operation The UNS32 operation.
 * @returns The unsigned result or a domain issue.
 */
function unsignedFunction(
    name: string,
    args: number[],
    operation: (value: number) => number
): ArithmeticEvaluation {
    return requireArgumentCount(name, args, 1, () => {
        if (!isUnsignedOperand(args[0])) {
            return issueEvaluation(ArithmeticExpressionErrorCode.unsignedDomain, { functionName: name });
        }
        return valueEvaluation([operation(Math.trunc(args[0])) >>> 0]);
    });
}

/**
 * Applies a bitwise binary operation after enforcing the CNC UNS32 operand domain.
 *
 * @param left The evaluated left operand.
 * @param right The evaluated right operand.
 * @param operation The JavaScript bitwise operation.
 * @param operator The source operator used in diagnostics.
 * @returns The 32-bit unsigned result or a domain issue.
 */
function applyUnsignedBitwise(
    left: number,
    right: number,
    operation: (left: number, right: number) => number,
    operator: string
): ArithmeticEvaluation {
    if (!isUnsignedOperand(left) || !isUnsignedOperand(right)) {
        return issueEvaluation(ArithmeticExpressionErrorCode.bitwiseDomain, { operator });
    }
    return valueEvaluation([operation(Math.trunc(left), Math.trunc(right)) >>> 0]);
}

/**
 * Applies a logical binary operation using CNC truth-value thresholds.
 *
 * @param left The evaluated left operand.
 * @param right The evaluated right operand.
 * @param operation The boolean operation.
 * @param operator The source operator used in diagnostics.
 * @returns Numeric 0/1 or a negative-operand issue.
 */
function applyLogical(
    left: number,
    right: number,
    operation: (left: boolean, right: boolean) => boolean,
    operator: string
): ArithmeticEvaluation {
    if (left < 0 || right < 0) {
        return issueEvaluation(ArithmeticExpressionErrorCode.logicalDomain, { operator });
    }
    return valueEvaluation([cncBoolean(operation(isCncTrue(left), isCncTrue(right)))]);
}

/**
 * Checks a function's argument count before executing its implementation.
 *
 * @param name The function name used in diagnostics.
 * @param args Evaluated arguments.
 * @param expected The required argument count.
 * @param evaluate The validated implementation callback.
 * @returns The callback result or an arity issue.
 */
function requireArgumentCount(
    name: string,
    args: number[],
    expected: number,
    evaluate: () => ArithmeticEvaluation
): ArithmeticEvaluation {
    return args.length === expected
        ? evaluate()
        : issueEvaluation(ArithmeticExpressionErrorCode.functionArguments, {
            functionName: name,
            expectedArguments: expected
        });
}

/**
 * Extracts a finite numeric primitive.
 *
 * @param value The evaluated primitive.
 * @returns The number, or `null` for strings and non-finite values.
 */
function requireNumber(value: ArithmeticPrimitive): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Checks whether a number fits the documented UNS32 operand range.
 *
 * @param value The numeric operand.
 * @returns `true` for finite values between 0 and 2^32 - 1.
 */
function isUnsignedOperand(value: number): boolean {
    return Number.isFinite(value) && value >= 0 && value <= UINT32_MAX;
}

/**
 * Converts a numeric CNC value into a boolean using the documented 0.5 threshold.
 *
 * @param value The numeric value.
 * @returns `true` when the value is at least 0.5.
 */
function isCncTrue(value: number): boolean {
    return value >= 0.5;
}

/**
 * Converts a boolean into the numeric CNC representation.
 *
 * @param value The boolean value.
 * @returns 1 for true and 0 for false.
 */
function cncBoolean(value: boolean): number {
    return value ? 1 : 0;
}

/**
 * Converts degrees to radians.
 *
 * @param degrees The angle in degrees.
 * @returns The angle in radians.
 */
function toRadians(degrees: number): number {
    return degrees * Math.PI / 180;
}

/**
 * Converts radians to degrees.
 *
 * @param radians The angle in radians.
 * @returns The angle in degrees.
 */
function toDegrees(radians: number): number {
    return radians * 180 / Math.PI;
}

/**
 * Normalizes an angle to the `[0, 180)` interval used for tangent singularity checks.
 *
 * @param value The angle in degrees.
 * @returns The normalized angle.
 */
function normalizeDegrees(value: number): number {
    return ((value % 180) + 180) % 180;
}

/**
 * Creates a successful evaluation result.
 *
 * @param values The resulting values.
 * @returns A certain, issue-free evaluation.
 */
function valueEvaluation(values: ArithmeticPrimitive[]): ArithmeticEvaluation {
    return { values, certainty: ArithmeticCertainty.certain, issues: [] };
}

/**
 * Creates an evaluation result containing one semantic issue.
 *
 * @param code Stable issue identifier.
 * @param message User-facing diagnostic text.
 * @returns An evaluation with no result values and one issue.
 */
function issueEvaluation(
    code: ArithmeticExpressionErrorCode,
    context: Omit<ArithmeticIssue, "code"> = {}
): ArithmeticEvaluation {
    return {
        values: [],
        certainty: ArithmeticCertainty.certain,
        issues: [{ code, ...context }]
    };
}

/**
 * Creates the conservative result for an expression that cannot be evaluated statically.
 *
 * @returns An unknown evaluation without values or issues.
 */
function unknownEvaluation(): ArithmeticEvaluation {
    return { values: [], certainty: ArithmeticCertainty.unknown, issues: [] };
}

/**
 * Applies a transformation to known values while preserving evaluation uncertainty and issues.
 *
 * @param evaluation The input evaluation.
 * @param operation The value transformation.
 * @returns The transformed evaluation.
 */
function combine(
    evaluation: ArithmeticEvaluation,
    operation: (values: ArithmeticPrimitive[]) => ArithmeticPrimitive[]
): ArithmeticEvaluation {
    if (evaluation.certainty === ArithmeticCertainty.unknown) {
        return evaluation;
    }
    return {
        ...evaluation,
        values: operation(evaluation.values),
        certainty: evaluation.certainty === ArithmeticCertainty.possible || evaluation.values.length > 1
            ? ArithmeticCertainty.possible
            : ArithmeticCertainty.certain
    };
}

/**
 * Merges two operand certainties while considering result cardinality.
 */
function mergeCertainty(
    left: ArithmeticCertainty,
    right: ArithmeticCertainty,
    valueCount: number
): ArithmeticCertainty {
    if (left === ArithmeticCertainty.unknown || right === ArithmeticCertainty.unknown) {
        return ArithmeticCertainty.unknown;
    }
    return left === ArithmeticCertainty.possible || right === ArithmeticCertainty.possible || valueCount > 1
        ? ArithmeticCertainty.possible
        : ArithmeticCertainty.certain;
}

/**
 * Merges a list of argument certainties while considering result cardinality.
 */
function mergeCertainties(certainties: ArithmeticCertainty[], valueCount: number): ArithmeticCertainty {
    if (certainties.includes(ArithmeticCertainty.unknown)) {
        return ArithmeticCertainty.unknown;
    }
    return certainties.includes(ArithmeticCertainty.possible) || valueCount > 1
        ? ArithmeticCertainty.possible
        : ArithmeticCertainty.certain;
}

/**
 * Builds argument combinations, capped to avoid exponential growth from uncertain inputs.
 *
 * @param groups Possible values for each argument.
 * @returns At most 128 combinations.
 */
function cartesianProduct(groups: ArithmeticPrimitive[][]): ArithmeticPrimitive[][] {
    return groups.reduce<ArithmeticPrimitive[][]>(
        (products, group) => products.flatMap(product =>
            group.map(value => [...product, value])
        ),
        [[]]
    ).slice(0, 128);
}

/**
 * Deduplicates primitive values while preserving their first occurrence order.
 *
 * @param values Values to deduplicate.
 * @returns The deduplicated values.
 */
function uniquePrimitives(values: ArithmeticPrimitive[]): ArithmeticPrimitive[] {
    return [...new Map(values.map(value => [typeof value + ":" + String(value), value])).values()];
}

/**
 * Deduplicates semantic issues by code and message.
 *
 * @param issues Issues to deduplicate.
 * @returns The deduplicated issues.
 */
function uniqueIssues(issues: ArithmeticIssue[]): ArithmeticIssue[] {
    return [...new Map(issues.map(issue => [
        JSON.stringify(issue),
        issue
    ])).values()];
}

/** Resolves a positive-domain function name to its stable enum code. */
function functionDomainCode(name: string): ArithmeticExpressionErrorCode {
    if (name === "SQRT") {
        return ArithmeticExpressionErrorCode.sqrtDomain;
    }
    if (name === "LN") {
        return ArithmeticExpressionErrorCode.lnDomain;
    }
    return ArithmeticExpressionErrorCode.logDomain;
}
