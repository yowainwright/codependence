export const RUBY_RUNTIME = String.raw`
require "json"
require "stringio"
require "rubygems"
raise "Ruby 3.3+ is required for the Bundler provider" if Gem::Version.new(RUBY_VERSION) < Gem::Version.new("3.3")
require "prism"
require "bundler"
Bundler.ui = Bundler::UI::Silent.new

def requirement(value)
  Gem::Requirement.new(*value.split(",").map(&:strip))
end

def requirement_text(value)
  parsed = requirement(value)
  return parsed.requirements.first.last.to_s if parsed.requirements.size == 1 && parsed.requirements.first.first == "="
  parsed.to_s
end

def base_version(value)
  bounds = requirement(value).requirements
  lower = bounds.reject { |operator, _| ["<", "<=", "!="].include?(operator) }
  (lower.empty? ? bounds : lower).map(&:last).max
end

def widened_bound(bound, target)
  old = bound.segments
  segments = target.segments.take(old.length)
  index = old.rindex { |segment| segment != 0 } || 0
  index = [index, segments.length - 1].min
  segments = segments.map.with_index { |segment, position| position > index ? 0 : segment }
  segments[index] += 1
  Gem::Version.new(segments.join("."))
end

def pessimistic_bound(bound, version)
  precision = bound.segments.take_while { |segment| segment.is_a?(Integer) }.length
  numeric = version.segments.take_while { |segment| segment.is_a?(Integer) }
  suffix = version.segments.drop(numeric.length)
  padded = Array.new(precision) { |index| numeric.fetch(index, 0) }
  "~> #{(padded + suffix).join('.')}"
end

def upgraded_bound(operator, bound, version)
  return pessimistic_bound(bound, version) if operator == "~>"
  return version.to_s if operator == "="
  return "#{operator} #{bound}" if Gem::Requirement.new("#{operator} #{bound}").satisfied_by?(version)
  return "#{operator} #{widened_bound(bound, version)}" if ["<", "<="].include?(operator)
  return nil if operator == "!="
  return ">= #{version}" if operator == ">"
  "#{operator} #{version}"
end

def upgraded_requirement(current, target)
  unless Gem::Version.correct?(target)
    return current if Gem::Version.correct?(current) && requirement(target).satisfied_by?(Gem::Version.new(current))
    return target.strip
  end
  version = Gem::Version.new(target)
  updated = requirement(current).requirements.filter_map { |operator, bound| upgraded_bound(operator, bound, version) }
  updated.empty? ? version.to_s : updated.join(", ")
end

def within_level(current, target, level)
  return true if level == "major"
  count = level == "patch" ? 2 : 1
  versions = [current, target].map do |version|
    segments = version.release.segments
    Array.new(count) { |index| segments.fetch(index, 0) }
  end
  versions[0] == versions[1]
end

def compare_versions(current, target, level)
  actual = requirement_text(current)
  from = base_version(current)
  exact = base_version(target)
  expected = upgraded_requirement(current, target)
  { actual: actual, from: from.to_s, exact: exact.to_s, expected: expected,
    changed: expected != actual, allowed: within_level(from, exact, level) }
end

class GemCalls < Prism::Visitor
  attr_reader :gems
  def initialize
    @gems = []
    @groups = []
  end

  def visit_call_node(node)
    arguments = node.arguments&.arguments || []
    if node.name == :group && node.receiver.nil?
      previous = @groups
      @groups = previous + arguments.filter_map { |arg| arg.unescaped.to_sym if arg.is_a?(Prism::SymbolNode) }
      super
      @groups = previous
      return
    end
    record_gem(node, arguments) if node.name == :gem && node.receiver.nil?
    if [:eval_gemfile, :gemspec].include?(node.name) && node.receiver.nil?
      @gems << { unsupported: node.name }
    end
    super
  end

  def record_gem(node, arguments)
    name, *rest = arguments
    unless name.is_a?(Prism::StringNode)
      @gems << { unsupported: "computed gem name" }
      return
    end
    versions = rest.take_while { |arg| !arg.is_a?(Prism::KeywordHashNode) && !arg.is_a?(Prism::HashNode) }
    option_groups = groups_from(rest.last)
    groups = @groups + option_groups
    section = !groups.empty? && (groups - [:development, :test]).empty? ? "devDependencies" : "dependencies"
    @gems << { name: name.unescaped, versions: versions, name_node: name, section: section }
  end

  def groups_from(options)
    return [] unless options.is_a?(Prism::KeywordHashNode) || options.is_a?(Prism::HashNode)
    options.elements.flat_map do |entry|
      next [] unless entry.is_a?(Prism::AssocNode) && entry.key.is_a?(Prism::SymbolNode)
      next [] unless [:group, :groups].include?(entry.key.unescaped.to_sym)
      value = entry.value
      values = value.is_a?(Prism::ArrayNode) ? value.elements : [value]
      values.filter_map { |node| node.unescaped.to_sym if node.is_a?(Prism::SymbolNode) }
    end
  end
end

def gem_calls(content, path)
  result = Prism.parse(content, filepath: path)
  raise "Invalid Gemfile syntax: #{result.errors.map(&:message).join('; ')}" unless result.success?
  visitor = GemCalls.new
  visitor.visit(result.value)
  visitor.gems
end

def parse_gemfile(path, content)
  manifest = { "filePath" => path, "dependencies" => {} }
  gem_calls(content, path).each do |gem|
    raise "Static onboarding cannot evaluate #{gem[:unsupported]}; use local Bundler evaluation" if gem[:unsupported]
    versions = gem[:versions]
    raise "Computed Gemfile requirement for #{gem[:name]} requires local Bundler evaluation" unless versions.all? { |node| node.is_a?(Prism::StringNode) }
    value = versions.empty? ? ">= 0" : requirement_text(versions.map(&:unescaped).join(", "))
    manifest[gem[:section]] ||= {}
    manifest[gem[:section]][gem[:name]] = value
  end
  manifest
end

def evaluated_dsl(path)
  dsl = Bundler::Dsl.new
  dsl.eval_gemfile(path)
  dsl
end

def read_gemfile(path, dependencies = nil)
  manifest = { "filePath" => path, "dependencies" => {} }
  locked = locked_versions
  (dependencies || evaluated_dsl(path).dependencies).each do |dependency|
    groups = dependency.groups
    section = !groups.empty? && (groups - [:development, :test]).empty? ? "devDependencies" : "dependencies"
    manifest[section] ||= {}
    manifest[section][dependency.name] = locked[dependency.name] || requirement_text(dependency.requirement.to_s)
  end
  manifest
end

def locked_versions
  lockfile = Bundler.default_lockfile
  return {} unless lockfile.file?
  specs = Bundler::LockfileParser.new(Bundler.read_file(lockfile)).specs
  specs.group_by(&:name).transform_values { |entries| entries.map(&:version).max.to_s }
end

def verify_locked_targets(targets)
  versions = locked_versions
  targets.each do |name, target|
    actual = versions[name]
    matches = actual && requirement(target).satisfied_by?(Gem::Version.new(actual))
    raise "Bundler resolved #{name} to #{actual || 'no version'}, expected #{target}. Use an exact Gemfile requirement to select that version." unless matches
  end
end

def string_edit(node, value)
  location = node.content_loc
  leading = location.slice[/\A\s*/]
  trailing = location.slice[/\s*\z/]
  [location.start_offset, location.length, "#{leading}#{value}#{trailing}"]
end

def removed_argument(nodes, index, tokens)
  node = nodes[index]
  previous = nodes[index - 1]
  comma = tokens.find do |token|
    token.type == :COMMA && token.location.start_offset >= previous.location.end_offset && token.location.end_offset <= node.location.start_offset
  end
  raise "Cannot safely remove a Gemfile requirement" unless comma
  [[comma.location.start_offset, comma.location.length, ""], [node.location.start_offset, node.location.length, ""]]
end

def rewrite_gem(gem, target, tokens)
  versions = gem[:versions]
  raise "Cannot rewrite computed Gemfile requirement for #{gem[:name]}" unless versions.all? { |node| node.is_a?(Prism::StringNode) }
  values = requirement(target).requirements.map { |operator, version| operator == "=" ? version.to_s : "#{operator} #{version}" }
  return [[gem[:name_node].location.end_offset, 0, ", #{values.map(&:dump).join(', ')}"]] if versions.empty?
  edits = versions.each_with_index.flat_map do |node, index|
    values[index] ? [string_edit(node, values[index])] : removed_argument(versions, index, tokens)
  end
  extra = values.drop(versions.length)
  edits << [versions.last.location.end_offset, 0, ", #{extra.map(&:dump).join(', ')}"] unless extra.empty?
  edits
end

def rewrite_file(path, targets)
  content = File.binread(path).force_encoding("UTF-8")
  calls = gem_calls(content, path)
  tokens = Prism.lex(content).value.map(&:first)
  changes = targets.flat_map do |name, target|
    matches = calls.select { |gem| gem[:name] == name }
    raise "Cannot locate dynamic gem declaration for #{name} in #{path}" if matches.empty?
    raise "Cannot rewrite ambiguous gem declarations for #{name} in #{path}" if matches.length > 1
    matches.flat_map { |gem| rewrite_gem(gem, target, tokens) }
  end
  changes.sort_by(&:first).reverse_each do |offset, length, replacement|
    content = content.byteslice(0, offset) + replacement + content.byteslice(offset + length..)
  end
  gem_calls(content, path)
  { path: path, content: content }
end

def rewrite_plan(path, targets)
  dependencies = evaluated_dsl(path).dependencies
  manifest = read_gemfile(path, dependencies)
  current = manifest.fetch("dependencies").merge(manifest.fetch("devDependencies", {}))
  changes = dependencies.filter_map do |dependency|
    target = targets[dependency.name]
    next unless target && requirement_text(target) != requirement_text(current.fetch(dependency.name))
    expected = upgraded_requirement(dependency.requirement.to_s, target)
    [dependency.gemfile.to_s, dependency.name, expected, expected != requirement_text(dependency.requirement.to_s)]
  end
  changes.group_by(&:first).map do |file, entries|
    root = File.dirname(File.expand_path(path)) + File::SEPARATOR
    raise "Included Gemfile is outside the project: #{file}" unless File.expand_path(file).start_with?(root)
    edits = entries.select(&:last).to_h { |_, name, target, _| [name, target] }
    rewrite_file(file, edits).merge(names: entries.map { |entry| entry[1] })
  end
end

def latest_version(path, name, current)
  dsl = evaluated_dsl(path)
  definition = dsl.to_definition(Bundler.default_lockfile, {})
  dependency = dsl.dependencies.find { |dep| dep.name == name }
  source = dependency&.source
  source ||= definition.resolve_remotely!.find { |spec| spec.name == name }&.source
  raise "No configured Bundler source found for #{name}" unless source
  source.add_dependency_names([name])
  source.remote!
  prerelease = current && requirement(current).prerelease?
  candidates = source.specs.search(name).reject { |spec| spec.version.prerelease? && !prerelease }
  compatible = candidates.select { |spec| Gem::Platform.match_spec?(spec) && spec.required_ruby_version.satisfied_by?(Gem.ruby_version) }
  latest = compatible.map(&:version).max
  raise "No compatible version found for #{name} in its configured Bundler source" unless latest
  latest.to_s
end

def ruby_operation(operation, path, payload)
  case operation
  when "parse" then parse_gemfile(path, payload.fetch("content"))
  when "read" then read_gemfile(path)
  when "rewrite" then rewrite_plan(path, payload)
  when "latest" then latest_version(path, payload.fetch("name"), payload["current"])
  when "compare"
    compare_versions(payload.fetch("current"), payload.fetch("target"), payload.fetch("level"))
  when "expected" then upgraded_requirement(payload.fetch("current"), payload.fetch("target"))
  when "version"
    value = payload.fetch("value")
    { bumpCharacter: value, bumpVersion: requirement_text(value), exactVersion: base_version(value).to_s }
  when "level"
    within_level(base_version(payload.fetch("current")), base_version(payload.fetch("target")), payload.fetch("level"))
  when "lock"
    require "bundler/cli"
    Bundler::CLI.start(["lock", "--gemfile", path, "--update", *payload.fetch("names"), "--conservative"])
    verify_locked_targets(payload.fetch("targets"))
    true
  else raise "Unknown Bundler operation"
  end
end

begin
  operation, path, input = ARGV
  ENV["BUNDLE_GEMFILE"] = path unless path.empty? || operation == "parse"
  output = $stdout
  $stdout = StringIO.new
  result = ruby_operation(operation, path, JSON.parse(input))
  output.write(JSON.generate(result))
rescue StandardError, LoadError => error
  warn error.message
  exit 1
end
`;
