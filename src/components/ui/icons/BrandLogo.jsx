import PropTypes from 'prop-types';
import { cn } from '../cn';
import { baseSvgProps } from './svgProps';

/**
 * BrandLogo — 顶着嫩芽的小脑袋（"问知"拟人化）
 *
 * 是问知轩的人格化锚点。嫩芽呼应五档生长（种子 → 森林），
 * 头顶的芽和脸一起随对话状态变化：
 *   - default  双叶嫩芽 + 常态笑脸
 *   - thinking 芽卷成问号 + 眼睛上瞟
 *   - error    双叶耷拉 + 一只眼眯着、波浪嘴
 *   - happy    双叶竖起 + 眯眼大笑
 *
 * 小尺寸（20–24px）只靠头形 + 芽的轮廓辨认，眼睛用实心圆点保证可读。
 *
 * @example
 *   <BrandLogo size={48} />
 *   <BrandLogo size={32} expression="thinking" />
 */
const leaf = (d) => <path d={d} fill="currentColor" fillOpacity="0.2" />;
const eye = (cx, cy) => <circle cx={cx} cy={cy} r="1" fill="currentColor" stroke="none" />;

const expressionPaths = {
  default: {
    sprout: (
      <>
        <path d="M12 6 V3.6" />
        {leaf('M12 4.4 Q12.8 1.8 16 2 Q15.4 4.8 12 4.4 Z')}
        {leaf('M12 4.8 Q11.2 2.8 8.6 3 Q9 5.2 12 4.8 Z')}
      </>
    ),
    leftEye:  eye(9.2, 13.6),
    rightEye: eye(14.8, 13.6),
    mouth:    <path d="M9.8 17 Q12 18.6 14.2 17" />,
  },
  thinking: {
    sprout:   <path d="M9.4 3.6 Q9.4 1.2 12 1.2 Q14.6 1.2 14.6 3.2 Q14.6 4.4 13.1 5 Q12 5.4 12 6" />,
    leftEye:  eye(10.2, 12.6),
    rightEye: eye(15.6, 12.6),
    mouth:    <path d="M10.8 17.6 H13.2" />,
  },
  error: {
    sprout: (
      <>
        <path d="M12 6 V3.8" />
        {leaf('M12 4.2 Q14.6 3.6 15.8 5.8 Q13.2 6.4 12 4.2 Z')}
        {leaf('M12 4.6 Q9.8 4.2 8.6 6.2 Q11 6.6 12 4.6 Z')}
      </>
    ),
    leftEye:  eye(9.2, 13.6),
    rightEye: <path d="M14 13.6 H15.8" />,
    mouth:    <path d="M9.6 17.8 Q10.8 16.7 12 17.6 Q13.2 18.5 14.4 17.4" />,
  },
  happy: {
    sprout: (
      <>
        <path d="M12 6 V3.2" />
        {leaf('M12 4 Q12.4 1.2 15.4 0.9 Q15.4 3.8 12 4 Z')}
        {leaf('M12 4.2 Q11.6 1.6 8.6 1.4 Q8.8 4 12 4.2 Z')}
      </>
    ),
    leftEye:  <path d="M8 14 Q9.2 12.4 10.4 14" />,
    rightEye: <path d="M13.6 14 Q14.8 12.4 16 14" />,
    mouth:    <path d="M9.4 16.4 Q12 19.6 14.6 16.4 Z" fill="currentColor" fillOpacity="0.2" />,
  },
};

function BrandLogo({ size = 32, className, expression = 'default', title, ...rest }) {
  const expr = expressionPaths[expression] ?? expressionPaths.default;
  const labelled = Boolean(title);

  return (
    <svg
      {...baseSvgProps}
      width={size}
      height={size}
      role={labelled ? 'img' : undefined}
      aria-hidden={labelled ? undefined : 'true'}
      aria-label={title}
      className={cn('text-ink-900 shrink-0', className)}
      {...rest}
    >
      <circle cx="12" cy="14" r="8" />
      {expr.sprout}
      {expr.leftEye}
      {expr.rightEye}
      {expr.mouth}
    </svg>
  );
}

BrandLogo.propTypes = {
  size: PropTypes.oneOfType([PropTypes.number, PropTypes.string]),
  className: PropTypes.string,
  expression: PropTypes.oneOf(Object.keys(expressionPaths)),
  title: PropTypes.string,
};

export default BrandLogo;
